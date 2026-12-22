// DOM
const chatInput = document.getElementById('chat-input');
const sendBtn = document.getElementById('send-btn');
const initialView = document.getElementById('initial-view');
const chatView = document.getElementById('chat-view');
const chatScrollArea = document.getElementById('chat-scroll-area');
const historyList = document.getElementById('history-list');

// File Attachment DOM
const fileInput = document.getElementById('file-input');
const attachBtn = document.querySelector('.attach-btn');
const attachedFilesContainer = document.getElementById('attached-files-container');

// Icons
const sparkleSVG = `
<svg width="24" height="24" viewBox="0 0 24 24" fill="url(#avatar-gradient)" stroke="none">
    <defs>
        <linearGradient id="avatar-gradient" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#4e8cff" />
            <stop offset="50%" stop-color="#b15bff" />
            <stop offset="100%" stop-color="#ff7f7f" />
        </linearGradient>
    </defs>
    <path d="M12 2l2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4L12 2z"/>
</svg>`;

// --- State Management ---
let chatSessions = {};
let currentSessionId = null;
let attachedFilesContext = [];
let databaseFilesList = [];

async function loadDatabaseFilesList() {
    try {
        console.log('📊 Fetching database files...');
        const response = await fetch('/api/database-files');
        const data = await response.json();

        databaseFilesList = data.files || [];
        window.databaseFilesList = databaseFilesList;

        console.log('✅ Database files loaded:', databaseFilesList.length, databaseFilesList.map(f => f.filename));
        return true;
    } catch (error) {
        console.warn('⚠️ Could not fetch database files:', error);
        databaseFilesList = [];
        window.databaseFilesList = [];
        return false;
    }
}

function generateId() {
    return 'id-' + Math.random().toString(36).substr(2, 9);
}

function getSystemMessage() {
    let filesText = '';

    if (databaseFilesList.length > 0) {
        filesText = '\n\n📊 البيانات المتاحة حالياً في قاعدة البيانات:\n';
        databaseFilesList.forEach(file => {
            filesText += `${file.number}. ${file.filename} (${file.description})\n`;
        });
    } else {
        filesText = '\n\n📊 قاعدة البيانات متاحة ولكن لم يتم تحميل قائمة الملفات بعد.';
    }

    return `أنت مساعد ذكي متخصص في تحليل البيانات.${filesText}

القواعد:
✅ إذا سأل المستخدم عن الملفات أو قاعدة البيانات، استخدم بيانات السيرفر.
✅ إذا كان السؤال عادي مثل hi أو hello، رد بشكل طبيعي فقط.
✅ لا تحلل قاعدة البيانات إلا عند وجود سؤال فعلي يحتاج الملفات.
✅ أجب بشكل مباشر ومختصر.
✅ لا تُظهر التفكير أو خطوات التفكير.
✅ لا تطبع <think>.`;
}

function loadState() {
    const savedSessions = localStorage.getItem('agentx_sessions_v5');
    const savedCurrentId = localStorage.getItem('agentx_current_id_v5');

    if (savedSessions) {
        try {
            chatSessions = JSON.parse(savedSessions);
        } catch (e) {
            chatSessions = {};
        }
    }

    if (savedCurrentId && chatSessions[savedCurrentId]) {
        currentSessionId = savedCurrentId;
    } else {
        createNewSession();
    }

    renderSidebar();
    restoreCurrentChatUI();
}

function saveState() {
    try {
        localStorage.setItem('agentx_sessions_v5', JSON.stringify(chatSessions));
        localStorage.setItem('agentx_current_id_v5', currentSessionId);
    } catch (e) {
        if (e.name === 'QuotaExceededError') {
            console.warn('Local storage is full. Cannot save state permanently.');
        }
    }

    renderSidebar();
}

function createNewSession() {
    const id = generateId();
    const systemMessage = getSystemMessage();

    const assistantResponse = databaseFilesList.length > 0
        ? `مرحباً! 👋 أنا جاهز. لدي وصول إلى ${databaseFilesList.length} ملف داخل مجلد DataBase.

📁 الملفات المتاحة:
${databaseFilesList.map(f => `• ${f.filename}`).join('\n')}

اسألني عن ملف معين أو اسأل سؤالاً عاماً.`
        : `مرحباً! 👋 أنا جاهز. يمكنك سؤالي سؤالاً عاماً أو سؤالاً عن ملفات DataBase.`;

    chatSessions[id] = {
        title: 'محادثة جديدة',
        updatedAt: Date.now(),
        history: [
            {
                role: 'user',
                parts: [{ text: systemMessage }]
            },
            {
                role: 'model',
                parts: [{ text: assistantResponse }]
            }
        ]
    };

    currentSessionId = id;
    saveState();
    restoreCurrentChatUI();
}

function switchSession(id) {
    if (chatSessions[id]) {
        currentSessionId = id;
        saveState();
        restoreCurrentChatUI();
    }
}

function checkAndUpdateTitle(text) {
    const session = chatSessions[currentSessionId];

    if (session.title === 'محادثة جديدة' && session.history.length > 2) {
        const words = text.split(' ').slice(0, 5).join(' ');
        session.title = words.length > 30 ? words.substring(0, 30) + '...' : words;
    }

    session.updatedAt = Date.now();
    saveState();
}

// --- UI Rendering ---

function renderSidebar() {
    historyList.innerHTML = '';

    const sortedIds = Object.keys(chatSessions).sort(
        (a, b) => chatSessions[b].updatedAt - chatSessions[a].updatedAt
    );

    sortedIds.forEach(id => {
        const title = chatSessions[id].title;
        const div = document.createElement('div');

        div.className = 'history-item';

        if (id === currentSessionId) {
            div.style.backgroundColor = 'var(--btn-hover)';
            div.style.color = 'var(--text-primary)';
        }

        div.textContent = title;
        div.addEventListener('click', () => switchSession(id));
        historyList.appendChild(div);
    });
}

function restoreCurrentChatUI() {
    chatScrollArea.innerHTML = '';

    const session = chatSessions[currentSessionId];

    if (session.history.length <= 2) {
        initialView.classList.add('active');
        chatView.classList.remove('active');
    } else {
        initialView.classList.remove('active');
        chatView.classList.add('active');

        for (let i = 2; i < session.history.length; i++) {
            const msg = session.history[i];
            const isUser = msg.role === 'user';

            let rawText = '';
            const textPart = msg.parts.find(p => p.text);

            if (textPart) rawText = textPart.text;

            const el = createMessageElement(rawText, isUser);
            chatScrollArea.appendChild(el);
        }

        chatScrollArea.scrollTop = chatScrollArea.scrollHeight;
    }
}

// --- File Parsing ---

async function parseUniversalFile(file) {
    const lowerName = file.name.toLowerCase();

    if (
        lowerName.endsWith('.csv') ||
        lowerName.endsWith('.txt') ||
        lowerName.endsWith('.md') ||
        lowerName.endsWith('.json')
    ) {
        const text = await file.text();
        return {
            name: file.name,
            type: 'text',
            content: text
        };
    }

    if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
        const arrayBuffer = await file.arrayBuffer();
        const workbook = XLSX.read(arrayBuffer, { type: 'array' });

        let fullCsv = '';

        workbook.SheetNames.forEach(sheetName => {
            const worksheet = workbook.Sheets[sheetName];
            fullCsv += `[Sheet: ${sheetName}]\n`;
            fullCsv += XLSX.utils.sheet_to_csv(worksheet) + '\n\n';
        });

        return {
            name: file.name,
            type: 'text',
            content: fullCsv
        };
    }

    if (lowerName.endsWith('.pdf')) {
        const base64 = await readFileAsBase64(file);

        return {
            name: file.name,
            type: 'native',
            mimeType: 'application/pdf',
            base64Data: base64
        };
    }

    if (file.type.startsWith('image/')) {
        const base64 = await readFileAsBase64(file);

        return {
            name: file.name,
            type: 'native',
            mimeType: file.type,
            base64Data: base64,
            isImage: true
        };
    }

    const text = await file.text();

    return {
        name: file.name,
        type: 'text',
        content: text
    };
}

function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();

        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = error => reject(error);

        reader.readAsDataURL(file);
    });
}

// --- Chat Input & Attachments ---

chatInput.addEventListener('input', function () {
    this.style.height = 'auto';
    this.style.height = this.scrollHeight + 'px';

    if (this.value.trim() !== '' || attachedFilesContext.length > 0) {
        sendBtn.classList.remove('disabled');
    } else {
        sendBtn.classList.add('disabled');
    }
});

attachBtn.addEventListener('click', () => {
    fileInput.click();
});

fileInput.addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;

    try {
        const parsed = await parseUniversalFile(file);
        attachedFilesContext.push(parsed);
        renderAttachedFiles();
        sendBtn.classList.remove('disabled');
    } catch (err) {
        alert('هذا الملف غير مدعوم ولا يمكن استخلاص معلومات منه');
    }

    fileInput.value = '';
});

function removeAttachedFile(index) {
    attachedFilesContext.splice(index, 1);
    renderAttachedFiles();

    if (chatInput.value.trim() === '' && attachedFilesContext.length === 0) {
        sendBtn.classList.add('disabled');
    }
}

function renderAttachedFiles() {
    attachedFilesContainer.innerHTML = '';

    attachedFilesContext.forEach((file, index) => {
        const chip = document.createElement('div');
        chip.className = 'attached-file-chip';

        let icon = `<span style="margin-left:4px;">📄</span>`;

        if (file.isImage) {
            icon = `<img src="data:${file.mimeType};base64,${file.base64Data}" style="width:16px;height:16px;border-radius:2px;margin-left:4px;object-fit:cover;">`;
        }

        chip.innerHTML = `
            <span style="display:flex;align-items:center;">${icon} <span class="file-name"></span></span>
            <button class="remove-file" title="إزالة">×</button>
        `;

        chip.querySelector('.file-name').textContent = file.name;
        chip.querySelector('.remove-file').addEventListener('click', () => removeAttachedFile(index));
        attachedFilesContainer.appendChild(chip);
    });
}

// --- UI Message Elements ---

function createMessageElement(content, isUser = false) {
    const wrapperDiv = document.createElement('div');
    wrapperDiv.className = `message-wrapper ${isUser ? 'user' : 'agent'}`;

    let avatarHTML = '';

    if (!isUser) {
        avatarHTML = `<div class="msg-avatar bot">${sparkleSVG}</div>`;
    }

    const contentDiv = document.createElement('div');
    contentDiv.className = 'msg-content';

    if (isUser) {
        let visualContent = content;

        if (visualContent.includes('البيانات المرفقة كمراجع:\nمرفق ملف')) {
            visualContent = visualContent.split('البيانات المرفقة كمراجع:\nمرفق ملف')[0].trim();
        }

        contentDiv.textContent = visualContent;
    } else {
        if (typeof marked !== 'undefined') {
            contentDiv.innerHTML = DOMPurify.sanitize(marked.parse(content));
        } else {
            contentDiv.textContent = content;
        }
    }

    if (!isUser) wrapperDiv.innerHTML = avatarHTML;

    wrapperDiv.appendChild(contentDiv);

    return wrapperDiv;
}

function showTypingIndicator() {
    const wrapperDiv = document.createElement('div');

    wrapperDiv.className = 'message-wrapper agent';
    wrapperDiv.innerHTML = `
        <div class="msg-avatar bot">${sparkleSVG}</div>
        <div class="msg-content typing-indicator">
            <span></span><span></span><span></span>
        </div>
    `;

    chatScrollArea.appendChild(wrapperDiv);
    chatScrollArea.scrollTop = chatScrollArea.scrollHeight;

    return wrapperDiv;
}

// --- API Calling ---

async function callOllamaAPI() {
    const url = `${window.location.origin}/api/chat`;
    const requestContents = JSON.parse(JSON.stringify(chatSessions[currentSessionId].history));

    return new Promise((resolve, reject) => {
        fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                sessionId: currentSessionId,
                messages: requestContents,
                think: false,
                num_predict: 300
            })
        }).then(response => {
            if (!response.ok) {
                throw new Error(`API Error: ${response.statusText}`);
            }

            if (!response.body) {
                throw new Error('Streaming response body is missing');
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder();

            let fullText = '';
            let isComplete = false;
            let sseBuffer = '';

            const readChunk = () => {
                reader.read().then(({ done, value }) => {
                    if (done) {
                        resolve(fullText);
                        return;
                    }

                    sseBuffer += decoder.decode(value, { stream: true });

                    const events = sseBuffer.split('\n\n');
                    sseBuffer = events.pop();

                    for (const eventText of events) {
                        const lines = eventText.split('\n');

                        for (const line of lines) {
                            if (!line.startsWith('data: ')) continue;

                            try {
                                const data = JSON.parse(line.slice(6));

                                if (data.chunk) {
                                    fullText += data.chunk;
                                    window.streamingCallback?.(data.chunk);
                                }

                                if (data.complete) {
                                    isComplete = true;
                                }

                                if (data.error) {
                                    reject(new Error(data.error));
                                    return;
                                }

                            } catch (e) {
                                console.error('SSE parse error:', e);
                            }
                        }
                    }

                    if (isComplete) {
                        resolve(fullText);
                        return;
                    }

                    readChunk();

                }).catch(reject);
            };

            readChunk();

        }).catch(reject);
    });
}

// --- Send Logic ---

async function handleSend() {
    const text = chatInput.value.trim();

    if (!text && attachedFilesContext.length === 0) return;

    if (initialView.classList.contains('active')) {
        initialView.classList.remove('active');
        chatView.classList.add('active');
    }

    let finalParts = [];

    const nativeAttachments = attachedFilesContext.filter(f => f.type === 'native');

    for (const f of nativeAttachments) {
        finalParts.push({
            inlineData: {
                data: f.base64Data,
                mimeType: f.mimeType
            }
        });
    }

    let finalPromptText = text || 'قم بمراجعة المرفقات.';
    let displayMessage = text;

    const textAttachments = attachedFilesContext.filter(f => f.type === 'text');

    if (textAttachments.length > 0) {
        const filesData = textAttachments
            .map(f => `مرفق ملف "${f.name}":\n\`\`\`\n${f.content}\n\`\`\``)
            .join('\n\n');

        finalPromptText = finalPromptText + '\n\nالبيانات المرفقة كمراجع للرد:\n' + filesData;
    }

    if (attachedFilesContext.length > 0) {
        displayMessage = `[مرفقات: ${attachedFilesContext.map(f => f.name).join(', ')}]\n\n` + displayMessage;
    }

    finalParts.push({ text: finalPromptText });

    chatSessions[currentSessionId].history.push({
        role: 'user',
        parts: finalParts
    });

    checkAndUpdateTitle(displayMessage || finalPromptText);

    chatInput.value = '';
    chatInput.style.height = 'auto';
    chatInput.dispatchEvent(new Event('input'));

    attachedFilesContext = [];
    renderAttachedFiles();

    const userMsgEl = createMessageElement(displayMessage || finalPromptText, true);
    chatScrollArea.appendChild(userMsgEl);
    chatScrollArea.scrollTop = chatScrollArea.scrollHeight;

    const typingEl = showTypingIndicator();
    let agentMsgEl = null;

    try {
        let streamedText = '';
        let updateScheduled = false;

        const updateUI = () => {
            updateScheduled = false;

            if (!agentMsgEl) {
                typingEl.remove();
                agentMsgEl = createMessageElement(streamedText, false);
                chatScrollArea.appendChild(agentMsgEl);
            } else {
                const contentDiv = agentMsgEl.querySelector('.msg-content');

                if (typeof marked !== 'undefined') {
                    contentDiv.innerHTML = DOMPurify.sanitize(marked.parse(streamedText));
                } else {
                    contentDiv.textContent = streamedText;
                }
            }

            chatScrollArea.scrollTop = chatScrollArea.scrollHeight;
        };

        window.streamingCallback = chunk => {
            streamedText += chunk;

            if (!updateScheduled) {
                updateScheduled = true;
                requestAnimationFrame(updateUI);
            }
        };

        const responseText = await callOllamaAPI();

        if (agentMsgEl) {
            typingEl.remove();
        } else {
            typingEl.remove();
            agentMsgEl = createMessageElement(responseText, false);
            chatScrollArea.appendChild(agentMsgEl);
        }

        chatSessions[currentSessionId].history.push({
            role: 'model',
            parts: [{ text: responseText }]
        });

        saveState();
        window.streamingCallback = null;

    } catch (error) {
        console.error('Ollama Error:', error);

        typingEl?.remove?.();

        chatSessions[currentSessionId].history.pop();
        saveState();

        const errorEl = createMessageElement('عذراً، حدث خطأ: ' + error.message, false);
        chatScrollArea.appendChild(errorEl);

        window.streamingCallback = null;
    }
}

// --- Event Listeners ---

sendBtn.addEventListener('click', () => {
    if (!sendBtn.classList.contains('disabled')) handleSend();
});

chatInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();

        if (!sendBtn.classList.contains('disabled')) {
            handleSend();
        }
    }
});

document.querySelectorAll('.card').forEach(card => {
    card.addEventListener('click', () => {
        const title = card.querySelector('.card-title').textContent;
        const desc = card.querySelector('.card-desc').textContent;

        chatInput.value = `${title} ${desc}`;
        chatInput.dispatchEvent(new Event('input'));

        handleSend();
    });
});

document.getElementById('new-chat-btn').addEventListener('click', () => {
    createNewSession();
});

// Start app
document.addEventListener('DOMContentLoaded', async () => {
    console.log('🚀 Initializing app...');
    await loadDatabaseFilesList();
    console.log('✓ Database loading complete. Files:', databaseFilesList.length);
    loadState();
    console.log('✓ App initialized');
});

if (document.readyState !== 'loading') {
    (async () => {
        console.log('🚀 [Immediate] Initializing app...');
        await loadDatabaseFilesList();
        console.log('✓ [Immediate] Database loading complete. Files:', databaseFilesList.length);
        loadState();
    })();
}