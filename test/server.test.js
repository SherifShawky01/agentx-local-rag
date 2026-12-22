// Starts the real server against a fake Ollama, so no model is needed.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const PORT = 3917, URL_ = `http://127.0.0.1:${PORT}`;
let route = {}, lastPrompt = '', fake, app;

before(async () => {
  fake = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const { stream, messages } = JSON.parse(body);
    if (stream) {
      lastPrompt = messages.at(-1).content;
      res.end(JSON.stringify({ message: { content: 'answer' }, done: true }) + '\n');
    } else {
      res.end(JSON.stringify({ message: { content: JSON.stringify(route) }, done: true }));
    }
  }).listen(0, '127.0.0.1');
  await once(fake, 'listening');
  app = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT, OLLAMA_HOST: `http://127.0.0.1:${fake.address().port}` },
  });
  // keep reading: closing stdout early would crash the server on its next log line
  await new Promise((ready) => app.stdout.on('data', (d) => String(d).includes('running at') && ready()));
});
after(() => { app.kill(); fake.close(); });

async function ask(text) {
  const res = await fetch(`${URL_}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // the page always sends two opening messages first
    body: JSON.stringify({ sessionId: 's', messages: [{ role: 'user', parts: [{ text: 'x' }] }, { role: 'model', parts: [{ text: 'x' }] }, { role: 'user', parts: [{ text }] }] }),
  });
  const events = (await res.text()).split('\n\n').filter(Boolean).map((e) => JSON.parse(e.slice(6)));
  return events.at(-1);
}

test('loads the sample documents', async () => {
  const health = await (await fetch(`${URL_}/api/health`)).json();
  assert.ok(health.filesLoaded.some((f) => f.name === 'sample-sales.csv' && f.type === 'csv'));
});

test('a document question retrieves the right file and gives it to the model', async () => {
  route = { route: 'database_question', target_file: null, query: 'annual leave days' };
  const out = await ask('How many days of annual leave do we have?');
  assert.equal(out.usedDatabase, true);
  assert.equal(out.sources[0], 'sample-leave-policy.md');
  assert.match(lastPrompt, /24 days of paid annual leave/);
});

test('small talk does not touch the documents', async () => {
  route = { route: 'general_chat', target_file: null, query: 'hi' };
  const out = await ask('hi');
  assert.equal(out.usedDatabase, false);
  assert.doesNotMatch(lastPrompt, /DATABASE CONTEXT/);
});

test('a file summary is answered without the model, and is remembered', async () => {
  route = { route: 'file_summary', target_file: 'sample-sales.csv', query: '' };
  assert.match((await ask('what is in the sales file?')).text, /Rows: 6/);
  route = { route: 'file_summary', target_file: null, query: '' };
  assert.deepEqual((await ask('and what about it?')).sources, ['sample-sales.csv']);
});

test('documents and server code cannot be downloaded', async () => {
  for (const path of ['/server.js', '/package.json', '/DataBase/sample-sales.csv', '/.env.example']) {
    assert.equal((await fetch(URL_ + path)).status, 404, path);
  }
  assert.equal((await fetch(URL_ + '/')).status, 200);
});
