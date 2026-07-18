const express = require('express');
const cors = require('cors');
const multer = require('multer');

const app = express();
// Enable CORS so your local index.html can talk to this server
app.use(cors());

// Use multer to handle incoming file uploads in memory
const upload = multer({ storage: multer.memoryStorage() });

const http = require('http');
const { WebSocketServer } = require('ws');

// Wrap the Express app in a standard Node HTTP server
const server = http.createServer(app);

// Initialize the WebSocket Server on top of it
const wss = new WebSocketServer({ server });

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

app.post('/transcribe', upload.single('file'), async (req, res) => {
    console.log('Received audio file for transcription...');

    try {
        const apiKey = req.body.apiKey;
        if (!apiKey) {
            return res.status(400).json({ error: 'API key is missing' });
        }

        // Convert the Node buffer back into a standard Blob for the OpenAI request
        const audioBlob = new Blob([req.file.buffer], { type: req.file.mimetype });

        // Construct the payload for OpenAI
        const formData = new FormData();
        formData.append('file', audioBlob, 'audio.wav');
        formData.append('model', 'whisper-1');
        formData.append('response_format', 'verbose_json');
        formData.append('prompt', 'Please include punctuation.');

        // Make the server-to-server call to Whisper (bypassing browser CORS)
        const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${apiKey}`
            },
            body: formData
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error.message || 'OpenAI API request failed');
        }

        console.log('Transcription successful. Sending back to client.');
        res.json(data);

    } catch (error) {
        console.error('Gateway Error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

wss.on('connection', (ws) => {
    console.log('UI connected to real-time WebSocket stream.');

    // Listen for messages coming from the browser
    ws.on('message', (message) => {
        const event = JSON.parse(message);

        if (event.type === 'START_AGENT_PIPELINE') {
            console.log('\n--- NEW SESSION CONTEXT RECEIVED ---');

            const workspaceDir = path.join(__dirname, 'openclaw_workspace');
            const inputFile = path.join(workspaceDir, 'session_context.json');
            const outputFile = path.join(workspaceDir, 'output_script.md');

            // --- NEW: Ensure the workspace directory exists before writing ---
            if (!fs.existsSync(workspaceDir)) {
                fs.mkdirSync(workspaceDir, { recursive: true });
                console.log(`Created missing workspace directory at: ${workspaceDir}`);
            }

            // 1. Write the payload to the workspace so OpenClaw can read it.
            fs.writeFileSync(inputFile, JSON.stringify(event.payload, null, 2));

            // 2. Ensure output file exists and is empty before we start monitoring
            fs.writeFileSync(outputFile, '');

            ws.send(JSON.stringify({ status: 'ACK', message: 'Gateway received context. Waking OpenClaw daemon...' }));

            // 3. Spawn the OpenClaw daemon natively (removed the unsupported --verbose flag)
            // Trigger the agent turn in the current workspace directory
            // 3. Spawn the OpenClaw daemon natively
            // Trigger the first agent in the sequential pipeline
            const openclawProcess = spawn('openclaw', [
                'agent',
                '--message-file', 'session_context.json',
                '--agent', 'segmenter'
            ], { cwd: workspaceDir, shell: true });

            openclawProcess.stdout.on('data', (data) => {
                const text = data.toString();
                console.log(`[OpenClaw Daemon]: ${text.trim()}`);

                // Broadcast the terminal output directly to the UI!
                ws.send(JSON.stringify({
                    type: 'SCRIPT_UPDATE',
                    payload: text
                }));
            });

            openclawProcess.stderr.on('data', (data) => {
                console.error(`[OpenClaw Error]: ${data.toString().trim()}`);
            });

            // 4. Monitor the Writer agent's output file in real-time
            let previousContent = '';
            const watcher = fs.watch(outputFile, (eventType) => {
                if (eventType === 'change') {
                    const currentContent = fs.readFileSync(outputFile, 'utf8');

                    const newText = currentContent.replace(previousContent, '');
                    if (newText.length > 0) {
                        previousContent = currentContent;
                        ws.send(JSON.stringify({
                            type: 'SCRIPT_UPDATE',
                            payload: newText
                        }));
                    }
                }
            });

            // 5. Catch the exit code and verify success
            openclawProcess.on('close', (code) => {
                watcher.close(); // Stop watching the file

                if (code === 0) {
                    console.log(`OpenClaw pipeline finished successfully.`);
                    ws.send(JSON.stringify({ type: 'PIPELINE_COMPLETE', message: 'Script generation finished.' }));
                } else {
                    console.error(`OpenClaw crashed with exit code ${code}`);
                    // Send an error message to the UI so you aren't left guessing
                    ws.send(JSON.stringify({
                        type: 'SCRIPT_UPDATE',
                        payload: `\n\n**[SYSTEM ERROR]** OpenClaw execution failed. Check Node terminal for details.`
                    }));
                    ws.send(JSON.stringify({ type: 'PIPELINE_COMPLETE', message: 'Pipeline aborted.' }));
                }
            });
        }
    });

    ws.on('close', () => {
        console.log('UI disconnected.');
    });
});

const PORT = 3000;
server.listen(PORT, () => {
    console.log(`Node Gateway & WebSocket Server running natively on port ${PORT}`);
});