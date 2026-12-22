import express from 'express';
import { Ollama } from 'ollama';
import fs from 'fs';
import { parse } from 'csv-parse/sync';
import XLSX from 'xlsx';
import pdfParse from 'pdf-parse';
import mammoth from 'mammoth';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const app = express();
const PORT = process.env.PORT || 3000;
const ollama = new Ollama({ host: process.env.OLLAMA_HOST || 'http://127.0.0.1:11434' });

app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ limit: '100mb', extended: true }));
// Only public/ is served: the documents and the server code must never be downloadable.
app.use(express.static(path.join(__dirname, 'public')));

const DEFAULT_OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'qwen3.5:4b';
const ROUTER_MODEL = process.env.ROUTER_MODEL || DEFAULT_OLLAMA_MODEL;

let databaseContent = [];
let databaseChunks = [];
const sessionMemory = new Map();

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function normalizeText(text) {
    return String(text || '')
        .replace(/\r/g, ' ')
        .replace(/\t/g, ' ')
        .replace(/[^\p{L}\p{N}\s._:/\\()\-]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function tokenize(text) {
    const stopwords = new Set([
        'a', 'an', 'the', 'is', 'are', 'am', 'was', 'were',
        'what', 'who', 'when', 'where', 'why', 'how',
        'do', 'does', 'did', 'can', 'could', 'would', 'should',
        'please', 'pls', 'tell', 'me', 'about', 'from',
        'in', 'on', 'of', 'to', 'for', 'and', 'or',
        'hi', 'hello', 'hey', 'thanks', 'thank', 'you',
        'ما', 'ماذا', 'من', 'متى', 'اين', 'أين', 'كيف',
        'هل', 'في', 'على', 'عن', 'الى', 'إلى', 'و',
        'يا', 'لو', 'ممكن', 'اشرح', 'عرف', 'شكرا',
        'اهلا', 'أهلا', 'مرحبا'
    ]);

    return normalizeText(text)
        .split(/\s+/)
        .map(t => t.trim())
        .filter(t => t.length > 2)
        .filter(t => !stopwords.has(t));
}

function getTextFromMessage(msg) {
    if (!msg) return '';

    if (Array.isArray(msg.parts)) {
        return msg.parts
            .filter(p => p.text && typeof p.text === 'string')
            .map(p => p.text)
            .join('\n\n');
    }

    if (typeof msg.content === 'string') {
        return msg.content;
    }

    return '';
}

function chunkText(text, chunkSize = 1400, overlap = 250) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];

    const chunks = [];
    let start = 0;

    while (start < clean.length) {
        const end = Math.min(clean.length, start + chunkSize);
        const chunk = clean.slice(start, end).trim();

        if (chunk.length > 50) {
            chunks.push(chunk);
        }

        if (end >= clean.length) break;
        start = end - overlap;
    }

    return chunks;
}

function createChunksForFile(file) {
    if (!file || !file.data) return [];

    if (file.type === 'image') {
        return [{
            filename: file.filename,
            type: file.type,
            text: `[Image file: ${file.filename}. OCR/vision is not enabled, so visual content cannot be read by this text-only model.]`,
            chunkIndex: 0,
            tokens: new Set(tokenize(`${file.filename} image photo picture صورة`))
        }];
    }

    const chunks = chunkText(file.data, 1400, 250);

    return chunks.map((chunk, idx) => ({
        filename: file.filename,
        type: file.type,
        text: chunk,
        chunkIndex: idx,
        tokens: new Set(tokenize(`${file.filename} ${chunk}`))
    }));
}

function scoreChunk(query, chunk) {
    const queryTokens = tokenize(query);
    if (queryTokens.length === 0) return 0;

    const chunkNorm = normalizeText(chunk.text);
    const filenameNorm = normalizeText(chunk.filename);
    const queryNorm = normalizeText(query);

    let score = 0;

    for (const token of queryTokens) {
        if (chunk.tokens.has(token)) score += 5;
        if (filenameNorm.includes(token)) score += 10;
        if (token.length >= 4 && chunkNorm.includes(token)) score += 2;
    }

    if (queryNorm.length >= 8 && chunkNorm.includes(queryNorm)) {
        score += 25;
    }

    return score;
}

function searchDatabase(query, topK = 8, onlyFilename = null) {
    let chunks = databaseChunks;

    if (onlyFilename) {
        chunks = chunks.filter(c => c.filename === onlyFilename);
    }

    return chunks
        .map(chunk => ({
            ...chunk,
            score: scoreChunk(query, chunk)
        }))
        .filter(chunk => chunk.score >= 5)
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
}

function formatDatabaseContext(results) {
    if (!results || results.length === 0) return '';

    let context = '\n\n==================== DATABASE CONTEXT ====================\n';
    context += 'Use these retrieved chunks from the local DataBase folder.\n';
    context += 'If the answer is not present in these chunks, say that clearly.\n\n';

    results.forEach((result, idx) => {
        context += `--- Retrieved chunk ${idx + 1} ---\n`;
        context += `Filename: ${result.filename}\n`;
        context += `Type: ${result.type}\n`;
        context += `Chunk: ${result.chunkIndex}\n`;
        context += `Content:\n${result.text.substring(0, 1800)}\n\n`;
    });

    context += '==========================================================\n';
    return context;
}

function getAllDatabaseSummary() {
    if (!databaseContent.length) {
        return 'No files are loaded from DataBase.';
    }

    return databaseContent.map((file, idx) => {
        let extra = '';

        if (file.type === 'pdf') extra = ` - pages: ${file.pages}`;
        if (file.type === 'excel') extra = ` - sheets: ${file.sheets?.map(s => s.name).join(', ')}`;
        if (file.type === 'csv') extra = ` - rows: ${file.records?.length || 0}`;
        if (file.type === 'docx') extra = ` - words: ${file.wordCount || 0}`;
        if (file.type === 'image') extra = ` - image metadata only; OCR/vision not enabled`;

        return `${idx + 1}. ${file.filename} (${file.type})${extra}`;
    }).join('\n');
}

function getDirectFileListAnswer() {
    if (!databaseContent.length) {
        return 'لا توجد ملفات محملة حالياً داخل مجلد DataBase.';
    }

    let text = 'الملفات الموجودة داخل مجلد DataBase هي:\n\n';

    databaseContent.forEach((file, idx) => {
        let details = '';

        if (file.type === 'pdf') details = `PDF - ${file.pages} صفحة`;
        else if (file.type === 'excel') details = `Excel - sheets: ${file.sheets?.map(s => s.name).join(', ') || 'غير معروف'}`;
        else if (file.type === 'csv') details = `CSV - ${file.records?.length || 0} صف`;
        else if (file.type === 'docx') details = `Word - حوالي ${file.wordCount || 0} كلمة`;
        else if (file.type === 'image') details = `صورة - لا يوجد OCR/vision حالياً`;
        else details = file.type;

        text += `${idx + 1}. ${file.filename} — ${details}\n`;
    });

    return text;
}

function getFileMetadataAnswer(file) {
    if (!file) return 'لم أجد هذا الملف داخل مجلد DataBase.';

    let text = `الملف: ${file.filename}\n`;
    text += `النوع: ${file.type}\n\n`;

    if (file.type === 'excel') {
        text += `يحتوي على ${file.sheets?.length || 0} sheet(s):\n`;

        file.sheets?.forEach((sheet, idx) => {
            text += `\n${idx + 1}. Sheet: ${sheet.name}\n`;
            text += `   Rows: ${sheet.rowCount}\n`;
            text += `   Columns: ${sheet.columns.join(', ') || 'غير واضحة'}\n`;

            if (sheet.sampleRows?.length > 0) {
                text += `   Sample row: ${JSON.stringify(sheet.sampleRows[0])}\n`;
            }
        });

        return text;
    }

    if (file.type === 'csv') {
        text += `Rows: ${file.records?.length || 0}\n`;
        text += `Columns: ${file.columns?.join(', ') || 'غير واضحة'}\n`;

        if (file.records?.length > 0) {
            text += `\nSample row:\n${JSON.stringify(file.records[0], null, 2)}\n`;
        }

        return text;
    }

    if (file.type === 'pdf') {
        text += `Pages: ${file.pages}\n\n`;
        text += `بداية النص المستخرج من الملف:\n`;
        text += file.data.substring(0, 1200) || 'لم يتم استخراج نص واضح من هذا الملف.';
        return text;
    }

    if (file.type === 'docx') {
        text += `Word count: ${file.wordCount || 0}\n\n`;
        text += `بداية النص:\n`;
        text += file.data.substring(0, 1200) || 'لم يتم استخراج نص واضح من هذا الملف.';
        return text;
    }

    if (file.type === 'image') {
        return `الملف ${file.filename} هو صورة، لكن السيرفر حالياً لا يحتوي على OCR أو vision model، لذلك أستطيع رؤية اسم الصورة فقط وليس محتواها البصري.`;
    }

    text += file.data.substring(0, 1200);
    return text;
}

async function streamSSEText(res, text, meta = {}) {
    const pieces = String(text).match(/.{1,28}/gs) || [''];

    for (const piece of pieces) {
        res.write(`data: ${JSON.stringify({ chunk: piece })}\n\n`);
        await delay(10);
    }

    res.write(`data: ${JSON.stringify({
        complete: true,
        text,
        ...meta
    })}\n\n`);

    res.end();
}

function extractJSON(text) {
    const raw = String(text || '').trim();

    try {
        return JSON.parse(raw);
    } catch {}

    const match = raw.match(/\{[\s\S]*\}/);
    if (match) {
        try {
            return JSON.parse(match[0]);
        } catch {}
    }

    return null;
}

async function classifyIntent(userText, sessionId) {
    const mem = sessionMemory.get(sessionId) || {};
    const lastSelectedFile = mem.lastSelectedFile || null;

    const filesForPrompt = databaseContent.map(file => ({
        filename: file.filename,
        type: file.type
    }));

    const systemPrompt = `
You are an intent router for a local RAG assistant.

Classify the user's latest message into exactly one route:

1. general_chat
Use when:
- greeting
- personal chat
- user tells their name
- general knowledge question
- opinion question
- weather/current info question
- pasted code/HTML/logs asking "what is this", "fix this", or similar
- question does NOT clearly require local DataBase files

2. file_list
Use when:
- user asks what files are available
- user asks what files are in the database/folder

3. file_summary
Use when:
- user asks what a specific file contains
- user asks to summarize a specific file
- user asks "what about it/this file/that file" and last_selected_file is available
- user mentions a filename or clearly refers to one file

4. database_question
Use when:
- user asks about organization documents, policies, reports, contracts, procedures, manuals, internal data, HR, finance, compliance, customers, employees, projects, meeting notes, or anything likely inside DataBase
- user says according to the files/database/documents
- user asks a question that should be answered from the local files

Return ONLY valid JSON:
{
  "route": "general_chat | file_list | file_summary | database_question",
  "target_file": "exact filename from available_files or null",
  "query": "clean search query",
  "reason": "short reason"
}

Important:
- Do NOT choose database_question just because the user says "what is this" after pasting code/HTML.
- If the user pasted code/HTML, route must be general_chat unless they explicitly ask about DataBase.
- If unsure, use general_chat.
- target_file must be exactly one filename from available_files or null.
- Use last_selected_file only if the user says it/this file/that file/منه/فيه.

available_files:
${JSON.stringify(filesForPrompt, null, 2)}

last_selected_file:
${lastSelectedFile || 'null'}
`;

    try {
        const response = await ollama.chat({
            model: ROUTER_MODEL,
            messages: [
                {
                    role: 'system',
                    content: systemPrompt
                },
                {
                    role: 'user',
                    content: userText
                }
            ],
            stream: false,
            think: false,
            options: {
                temperature: 0,
                num_predict: 120
            }
        });

        const parsed = extractJSON(response.message?.content);

        if (!parsed || !parsed.route) {
            return {
                route: 'general_chat',
                target_file: null,
                query: userText,
                reason: 'router fallback'
            };
        }

        const validRoutes = new Set([
            'general_chat',
            'file_list',
            'file_summary',
            'database_question'
        ]);

        if (!validRoutes.has(parsed.route)) {
            parsed.route = 'general_chat';
        }

        if (
            parsed.target_file &&
            !databaseContent.some(f => f.filename === parsed.target_file)
        ) {
            parsed.target_file = null;
        }

        if (!parsed.query) parsed.query = userText;

        return parsed;

    } catch (error) {
        console.error('Router error:', error.message);

        return {
            route: 'general_chat',
            target_file: null,
            query: userText,
            reason: 'router error fallback'
        };
    }
}

function formatMessagesForOllama(messages, databaseContext = '') {
    const realMessages = messages.slice(2).slice(-8);

    const formatted = realMessages
        .map(msg => {
            const role = msg.role === 'model' ? 'assistant' : msg.role;
            const content = getTextFromMessage(msg);

            return {
                role,
                content
            };
        })
        .filter(msg => msg.content.trim() !== '');

    const systemMessage = {
        role: 'system',
        content:
`You are a helpful assistant.

Rules:
1. For normal chat, answer normally.
2. Use DATABASE CONTEXT only when it is provided.
3. If DATABASE CONTEXT is provided, answer from it first.
4. If the exact answer is not found in DATABASE CONTEXT, say clearly: "I could not find this exact answer in the DataBase files."
5. Do not invent data from files.
6. Be short and direct unless the user asks for details.
7. Do not show reasoning.
8. Do not output <think> tags.
9. Answer mostly in Arabic unless the user asks otherwise.`
    };

    formatted.unshift(systemMessage);

    for (let i = formatted.length - 1; i >= 0; i--) {
        if (formatted[i].role === 'user') {
            formatted[i].content = `/no_think\n${formatted[i].content}\n/no_think`;

            if (databaseContext) {
                formatted[i].content += databaseContext;
            }

            formatted[i].content += `\n\n/no_think\nAnswer directly. Do not show reasoning.`;
            break;
        }
    }

    return formatted;
}

// ----------------------
// File loaders
// ----------------------

async function loadCSVFile(filePath, filename) {
    const content = fs.readFileSync(filePath, 'utf-8');

    const records = parse(content, {
        columns: true,
        skip_empty_lines: true
    });

    const columns = records.length > 0 ? Object.keys(records[0]) : [];

    const textData = records
        .map((r, idx) => `Row ${idx + 1}: ${JSON.stringify(r)}`)
        .join('\n');

    return {
        type: 'csv',
        filename,
        data: textData,
        records,
        columns
    };
}

async function loadExcelFile(filePath, filename) {
    const workbook = XLSX.readFile(filePath);
    let allData = '';
    const sheets = [];

    workbook.SheetNames.forEach(sheetName => {
        const worksheet = workbook.Sheets[sheetName];
        const jsonData = XLSX.utils.sheet_to_json(worksheet, { defval: '' });
        const columns = jsonData.length > 0 ? Object.keys(jsonData[0]) : [];

        sheets.push({
            name: sheetName,
            data: jsonData,
            rowCount: jsonData.length,
            columns,
            sampleRows: jsonData.slice(0, 3)
        });

        allData += `\n[Sheet: ${sheetName}]\n`;
        allData += jsonData
            .map((r, idx) => `Row ${idx + 1}: ${JSON.stringify(r)}`)
            .join('\n');
        allData += '\n';
    });

    return {
        type: 'excel',
        filename,
        data: allData,
        sheets
    };
}

async function loadPDFFile(filePath, filename) {
    const dataBuffer = fs.readFileSync(filePath);
    const data = await pdfParse(dataBuffer);

    return {
        type: 'pdf',
        filename,
        data: data.text || '',
        pages: data.numpages
    };
}

async function loadDocxFile(filePath, filename) {
    const arrayBuffer = fs.readFileSync(filePath);
    const result = await mammoth.extractRawText({ buffer: arrayBuffer });
    const text = result.value || '';

    return {
        type: 'docx',
        filename,
        data: text,
        wordCount: text.split(/\s+/).filter(Boolean).length
    };
}

async function loadImageFile(filePath, filename) {
    const ext = path.extname(filename).toLowerCase();

    const mimeType =
        ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' :
        ext === '.png' ? 'image/png' :
        ext === '.gif' ? 'image/gif' :
        ext === '.webp' ? 'image/webp' :
        'application/octet-stream';

    return {
        type: 'image',
        filename,
        data: `[Image file: ${filename}. OCR/vision is not enabled in this server.]`,
        mimeType
    };
}

async function loadTextFile(filePath, filename) {
    const content = fs.readFileSync(filePath, 'utf-8');

    return {
        type: 'text',
        filename,
        data: content
    };
}

async function loadDatabaseFile(filePath, filename) {
    const ext = path.extname(filename).toLowerCase();

    try {
        if (ext === '.csv') return await loadCSVFile(filePath, filename);
        if (ext === '.xlsx' || ext === '.xls') return await loadExcelFile(filePath, filename);
        if (ext === '.pdf') return await loadPDFFile(filePath, filename);
        if (ext === '.docx' || ext === '.doc') return await loadDocxFile(filePath, filename);
        if (['.jpg', '.jpeg', '.png', '.gif', '.webp'].includes(ext)) return await loadImageFile(filePath, filename);
        if (['.txt', '.json', '.md', '.log'].includes(ext)) return await loadTextFile(filePath, filename);

        console.warn(`⚠️ Skipping unsupported file: ${filename}`);
        return null;

    } catch (error) {
        console.error(`❌ Error loading ${filename}:`, error.message);
        return null;
    }
}

async function loadDatabase() {
    const dbPath = path.join(__dirname, 'DataBase');

    databaseContent = [];
    databaseChunks = [];

    if (!fs.existsSync(dbPath)) {
        console.warn(`⚠️ DataBase folder not found at: ${dbPath}`);
        return;
    }

    const files = fs.readdirSync(dbPath);

    const supportedExtensions = [
        '.csv', '.xlsx', '.xls',
        '.pdf', '.docx', '.doc',
        '.txt', '.json', '.md', '.log',
        '.jpg', '.jpeg', '.png', '.gif', '.webp'
    ];

    for (const file of files) {
        const ext = path.extname(file).toLowerCase();

        if (!supportedExtensions.includes(ext)) {
            console.warn(`⚠️ Skipping unsupported file: ${file}`);
            continue;
        }

        const filePath = path.join(dbPath, file);

        console.log(`📂 Loading: ${file}...`);

        const loaded = await loadDatabaseFile(filePath, file);

        if (loaded) {
            databaseContent.push(loaded);

            const chunks = createChunksForFile(loaded);
            databaseChunks.push(...chunks);

            console.log(`✅ Loaded: ${file} (${loaded.type}) - ${chunks.length} chunk(s)`);
        }
    }

    console.log(`\n📚 Database ready! ${databaseContent.length} file(s), ${databaseChunks.length} chunk(s) loaded\n`);
}

// ----------------------
// Routes
// ----------------------

app.post('/api/chat', async (req, res) => {
    try {
        const { messages } = req.body;
        const sessionId = req.body.sessionId || 'default';

        if (!messages || !Array.isArray(messages)) {
            return res.status(400).json({ error: 'Invalid messages format' });
        }

        const lastUserMsg = messages.filter(m => m.role === 'user').pop();
        const userText = getTextFromMessage(lastUserMsg);

        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.socket?.setNoDelay(true);
        res.flushHeaders?.();

        const intent = await classifyIntent(userText, sessionId);
        console.log(`🧭 Router: ${intent.route} | target: ${intent.target_file || 'none'} | reason: ${intent.reason}`);

        if (intent.route === 'file_list') {
            await streamSSEText(res, getDirectFileListAnswer(), {
                usedDatabase: true,
                sources: databaseContent.map(f => f.filename)
            });
            return;
        }

        if (intent.route === 'file_summary') {
            let targetFile = null;

            if (intent.target_file) {
                targetFile = databaseContent.find(f => f.filename === intent.target_file);
            }

            if (!targetFile) {
                const mem = sessionMemory.get(sessionId);
                if (mem?.lastSelectedFile) {
                    targetFile = databaseContent.find(f => f.filename === mem.lastSelectedFile);
                }
            }

            if (targetFile) {
                const mem = sessionMemory.get(sessionId) || {};
                mem.lastSelectedFile = targetFile.filename;
                sessionMemory.set(sessionId, mem);

                await streamSSEText(res, getFileMetadataAnswer(targetFile), {
                    usedDatabase: true,
                    sources: [targetFile.filename]
                });
                return;
            }

            await streamSSEText(res, 'لم أستطع تحديد الملف المقصود. اسألني باسم الملف أو اطلب قائمة الملفات المتاحة.', {
                usedDatabase: false,
                sources: []
            });
            return;
        }

        let searchResults = [];
        let databaseContext = '';

        if (intent.route === 'database_question') {
            const onlyFilename = intent.target_file || null;

            searchResults = searchDatabase(intent.query || userText, 8, onlyFilename);
            databaseContext = formatDatabaseContext(searchResults);

            if (intent.target_file) {
                const mem = sessionMemory.get(sessionId) || {};
                mem.lastSelectedFile = intent.target_file;
                sessionMemory.set(sessionId, mem);
            }

            if (searchResults.length > 0) {
                console.log(`🔍 RAG found ${searchResults.length} chunk(s)`);
                console.log(`📌 Top sources: ${[...new Set(searchResults.map(r => r.filename))].join(', ')}`);
            } else {
                console.log(`ℹ️ Database route, but no chunks found.`);
            }
        }

        const ollamaMessages = formatMessagesForOllama(messages, databaseContext);

        const stream = await ollama.chat({
            model: DEFAULT_OLLAMA_MODEL,
            messages: ollamaMessages,
            stream: true,
            think: false,
            options: {
                temperature: 0.2,
                num_predict: req.body.num_predict || 300
            }
        });

        let fullResponse = '';

        for await (const chunk of stream) {
            if (chunk.message?.thinking) {
                continue;
            }

            let content = chunk.message?.content || '';

            content = content
                .replace(/<think>[\s\S]*?<\/think>/g, '')
                .replace(/<\/?think>/g, '');

            if (content) {
                fullResponse += content;
                res.write(`data: ${JSON.stringify({ chunk: content })}\n\n`);
            }
        }

        res.write(`data: ${JSON.stringify({
            complete: true,
            text: fullResponse,
            usedDatabase: searchResults.length > 0,
            sources: [...new Set(searchResults.map(r => r.filename))]
        })}\n\n`);

        res.end();

    } catch (error) {
        console.error('Chat API Error:', error.message);

        if (!res.headersSent) {
            return res.status(500).json({
                error: {
                    message: `Server error: ${error.message}`
                }
            });
        }

        if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify({ error: error.message })}\n\n`);
            res.end();
        }
    }
});

app.get('/api/health', (req, res) => {
    res.json({
        status: 'Server is running',
        model: DEFAULT_OLLAMA_MODEL,
        routerModel: ROUTER_MODEL,
        thinking: false,
        databaseLoaded: databaseContent.length > 0,
        filesLoaded: databaseContent.map(d => ({
            name: d.filename,
            type: d.type
        })),
        chunksLoaded: databaseChunks.length
    });
});

app.get('/api/database-files', (req, res) => {
    const files = databaseContent.map((file, idx) => {
        const descriptions = {
            csv: 'جداول بيانات CSV',
            excel: 'جداول Excel',
            pdf: 'وثيقة PDF',
            docx: 'وثيقة Word',
            doc: 'وثيقة Word',
            image: 'صورة',
            text: 'ملف نصي'
        };

        return {
            number: idx + 1,
            filename: file.filename,
            type: file.type,
            description: descriptions[file.type] || file.type
        };
    });

    res.json({
        count: files.length,
        files,
        chunksLoaded: databaseChunks.length,
        timestamp: new Date().toISOString()
    });
});

app.post('/api/reload-database', async (req, res) => {
    await loadDatabase();

    res.json({
        ok: true,
        filesLoaded: databaseContent.length,
        chunksLoaded: databaseChunks.length,
        files: databaseContent.map(f => ({
            filename: f.filename,
            type: f.type
        }))
    });
});

console.log('🔄 Loading database files...');
await loadDatabase();

app.listen(PORT, '127.0.0.1', () => {
    console.log(`🚀 Bot server running at http://localhost:${PORT}`);
    console.log(`📡 Streaming enabled through official Ollama JS package`);
    console.log(`🤖 Default model: ${DEFAULT_OLLAMA_MODEL}`);
    console.log(`🧭 Router model: ${ROUTER_MODEL}`);
    console.log(`🧠 Thinking disabled by default: think=false`);
    console.log(`📚 Multi-Format RAG enabled - ${databaseContent.length} file(s), ${databaseChunks.length} chunk(s) ready\n`);
});