# 🕵️‍♂️ Agentic YouTube Scriptwriter: True-Crime Edition

A zero-touch, multi-agent pipeline that transforms dry technical transcripts (e.g., BIM workflows, SketchUp, PlusSpec) into highly suspenseful, broadcast-ready true-crime documentary scripts. 

This project utilizes a **Node.js Gateway** with WebSockets to stream real-time output from an isolated **OpenClaw CLI daemon** directly to a frontend UI.

## 🏗️ Architecture

The pipeline uses a sequential multi-agent architecture. The Node.js server acts as a bridge, handling Whisper API audio transcriptions and spawning the OpenClaw daemon natively to process the narrative.

1. **The Segmenter (`segmenter.md`):** Parses the raw transcript, breaks it into logical beats, and establishes the dark, true-crime narrator tone.
2. **The Researcher (`researcher.md`):** Acts as a forensic background investigator, verifying technical claims and software workflows to add investigative weight.
3. **The Writer (`writer.md`):** The final node. Synthesizes the beats and research into a strict, meta-tag-free script alternating between raw voiceover and precise `Play Clip` video extraction timestamps.

## 📋 Prerequisites

Before you begin, ensure you have the following installed on your machine:
* **Node.js** (v16.x or higher)
* **npm** (Node Package Manager)
* **OpenClaw CLI** (Installed globally)
* An active **OpenAI API Key**

* 2. Install Node Dependencies
The gateway requires a few standard packages to handle routing, memory storage, and WebSockets.

npm install express cors multer ws

3. Authenticate the OpenClaw Daemon
OpenClaw uses an isolated SQLite auth store. You must configure your API key directly through the CLI so the agents have permission to run:

openclaw config set models.providers.openai.apiKey YOUR_OPENAI_API_KEY

4. Configure the OpenClaw Workspace
Ensure your openclaw.json file explicitly allows the Codex plugin to prevent execution warnings that can interrupt the data stream. Your openclaw.json should include:

{
  "plugins": {
    "allow": ["codex"]
  }
}

💻 Usage
1. Start the Node Gateway
Boot up the local server. This will initialize the Express app and the WebSocket server on port 3000.

node gateway.js

You should see the console output: Node Gateway & WebSocket Server running natively on port 3000

2. Launch the UI
Open index.html in your preferred web browser.

3. Run the Pipeline

Upload your raw audio/video file via the UI.

The frontend will send the file to the /transcribe endpoint where the Whisper API converts it to text.

The UI then emits a START_AGENT_PIPELINE WebSocket event.

The Node server writes the context to session_context.json and natively spawns the OpenClaw daemon (openclaw agent --message-file session_context.json --agent segmenter).

The daemon's stdout is piped directly back through the WebSocket, populating your UI with the final true-crime script in real-time!

⚙️ Modifying the Agents
The AI behavior is entirely governed by the Markdown skill files located in the ./agents/ directory.

Do not use the CLI to interactively chat with the agents, as this is designed to be a zero-touch pipeline.

If you wish to change the tone (e.g., from True-Crime to Corporate Tech), update the SYSTEM PROMPT, NEGATIVE CONSTRAINTS, and TEMPLATE TO MIMIC sections directly inside segmenter.md and writer.md.
