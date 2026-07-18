const dropzone = document.getElementById('dropzone');
const fileQueueList = document.getElementById('file-queue');
const startBtn = document.getElementById('start-btn');
const systemLogs = document.getElementById('system-logs');
const apiKeyInput = document.getElementById('openai-key');
const storyboardOutput = document.getElementById('storyboard-output');

let videoQueue = [];

// Establish real-time connection to the Gateway
const ws = new WebSocket('ws://localhost:3000');

ws.onopen = () => {
    logToSystem('WebSocket connected to Gateway. Ready for real-time streaming.');
};

ws.onmessage = (event) => {
    const data = JSON.parse(event.data);

    if (data.status === 'ACK') {
        logToSystem(`GATEWAY RESPONSE: ${data.message}`);
    }
    else if (data.type === 'SCRIPT_UPDATE') {
        // Dynamically append the markdown chunks to the screen as they arrive
        storyboardOutput.textContent += data.payload;
        // Auto-scroll to the bottom as the script gets longer
        storyboardOutput.scrollTop = storyboardOutput.scrollHeight;
    }
    else if (data.type === 'PIPELINE_COMPLETE') {
        logToSystem('✅ OpenClaw Pipeline Complete. Script is ready.');
        startBtn.disabled = false; // Re-enable the UI for the next video
    }
};

// --- UI & Logging Helpers ---
function logToSystem(message) {
    const timestamp = new Date().toISOString().split('T')[1].split('.')[0];
    systemLogs.textContent += `[${timestamp}] ${message}\n`;
    systemLogs.scrollTop = systemLogs.scrollHeight;
    console.log(message);
}

function updateQueueUI() {
    fileQueueList.innerHTML = '';
    videoQueue.forEach((file, index) => {
        const li = document.createElement('li');
        li.textContent = `[Batch ${index + 1}] ${file.name} (${(file.size / (1024 * 1024)).toFixed(2)} MB)`;
        fileQueueList.appendChild(li);
    });

    startBtn.disabled = videoQueue.length === 0;
}

// --- Drag and Drop Event Listeners ---
dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
});

dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('dragover');
});

dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');

    const droppedFiles = Array.from(e.dataTransfer.files);

    // Filter for video files only
    const validVideos = droppedFiles.filter(file => file.type.startsWith('video/'));

    if (validVideos.length > 0) {
        videoQueue.push(...validVideos);
        logToSystem(`Added ${validVideos.length} video(s) to queue.`);
        updateQueueUI();
    } else {
        logToSystem('Error: Only video files are accepted.');
    }
});

// --- Core Extraction Execution ---
startBtn.addEventListener('click', async () => {
    // Make sure they provided an API key before starting
    const apiKey = apiKeyInput.value.trim();
    if (!apiKey) {
        logToSystem('ERROR: Please enter an OpenAI API key.');
        startBtn.disabled = false;
        return;
    }

    // Process sequentially to prevent memory overflow
    for (let i = 0; i < videoQueue.length; i++) {
        const file = videoQueue[i];
        logToSystem(`Processing [${i + 1}/${videoQueue.length}]: ${file.name}`);
        
        try {
            // PHASE 1: Extract Audio & Metadata
            const result = await processVideoDrop(file);
            logToSystem(`SUCCESS: Audio extracted and downsampled.`);

            // PHASE 2: Slicing and Cloud Transcription
            logToSystem(`Slicing audio into 10-minute chunks for API compliance...`);

            // Use the raw audioBuffer returned from our updated processVideoDrop
            const audioChunks = sliceAudioBuffer(result.audioBuffer, 600);
            logToSystem(`Created ${audioChunks.length} chunks. Commencing sequential transcription.`);

            let masterSegments = [];
            let fullTranscriptionText = "";

            // Process each chunk one by one
            for (let j = 0; j < audioChunks.length; j++) {
                const chunk = audioChunks[j];
                logToSystem(`Transcribing chunk ${j + 1} of ${audioChunks.length}...`);

                // Convert this specific chunk to a WAV blob using the helper
                const chunkWavBlob = bufferToWav(chunk.buffer);

                // Cloud Transcription via Node Gateway
                const transcriptData = await transcribeAudio(chunkWavBlob, apiKey);

                // Offset the timestamps so extraction codes remain perfectly accurate
                const adjustedSegments = transcriptData.segments.map(seg => ({
                    ...seg,
                    start: seg.start + chunk.timeOffset,
                    end: seg.end + chunk.timeOffset
                }));

                masterSegments.push(...adjustedSegments);
                fullTranscriptionText += transcriptData.text + " ";
            }

            logToSystem(`SUCCESS: Full Transcription complete!`);

            // Package the final context object
            const sessionContext = {
                metadata: result.metadata,
                fullText: fullTranscriptionText.trim(),
                segments: masterSegments
            };

            logToSystem(`First segment: [${sessionContext.segments[0].start}s - ${sessionContext.segments[0].end}s] "${sessionContext.segments[0].text}"`);

            // PHASE 3 & 4: Blast it down the WebSocket to OpenClaw
            logToSystem('Streaming session context to OpenClaw gateway...');
            ws.send(JSON.stringify({
                type: 'START_AGENT_PIPELINE',
                payload: sessionContext
            }));

            logToSystem('-----------------------------------');

        } catch (error) {
            logToSystem(`FAILED on ${file.name}: ${error.message}`);
        }
    }

    logToSystem('--- Pipeline Extraction Complete ---');
    videoQueue = []; // Clear the queue after processing
    updateQueueUI();
});

// ==========================================
// UTILITY & HELPER FUNCTIONS
// ==========================================

// --- Web Audio API & Metadata Function (With Downsampling Optimization) ---
async function processVideoDrop(file) {
    const sessionMetadata = {
        originalFileName: file.name,
        fileSizeMB: (file.size / (1024 * 1024)).toFixed(2),
        fileType: file.type,
        processedAt: new Date().toISOString()
    };

    const arrayBuffer = await file.arrayBuffer();
    const audioContext = new (window.AudioContext || window.webkitAudioContext)();

    // Decode original heavy audio
    const originalBuffer = await audioContext.decodeAudioData(arrayBuffer);
    sessionMetadata.durationSeconds = parseFloat(originalBuffer.duration.toFixed(2));

    logToSystem('Downsampling audio to 16kHz Mono to optimize for Whisper...');

    // Downsample to 16kHz Mono to evade the 25MB limit
    const targetSampleRate = 16000;
    const offlineCtx = new OfflineAudioContext(
        1, // 1 channel (Mono)
        originalBuffer.duration * targetSampleRate, // Total frames needed
        targetSampleRate // Target sample rate
    );

    const source = offlineCtx.createBufferSource();
    source.buffer = originalBuffer;
    source.connect(offlineCtx.destination);
    source.start(0);

    // Render the new lightweight audio buffer
    const resampledBuffer = await offlineCtx.startRendering();

    return {
        metadata: sessionMetadata,
        audioBuffer: resampledBuffer // Return the raw buffer for slicing
    };
}

// --- Helper Function: Convert AudioBuffer to WAV ---
function bufferToWav(abuffer) {
    const numOfChan = abuffer.numberOfChannels;
    const length = abuffer.length * numOfChan * 2 + 44;
    const buffer = new ArrayBuffer(length);
    const view = new DataView(buffer);
    const channels = [];
    let i, sample, offset = 0, pos = 0;

    setUint32(0x46464952); // "RIFF"
    setUint32(length - 8); // file length - 8
    setUint32(0x45564157); // "WAVE"
    setUint32(0x20746d66); // "fmt " chunk
    setUint32(16); // length = 16
    setUint16(1); // PCM (uncompressed)
    setUint16(numOfChan);
    setUint32(abuffer.sampleRate);
    setUint32(abuffer.sampleRate * 2 * numOfChan); // avg. bytes/sec
    setUint16(numOfChan * 2); // block-align
    setUint16(16); // 16-bit
    setUint32(0x61746164); // "data" - chunk
    setUint32(length - pos - 4); // chunk length

    for (i = 0; i < abuffer.numberOfChannels; i++) {
        channels.push(abuffer.getChannelData(i));
    }

    while (pos < length) {
        for (i = 0; i < numOfChan; i++) {
            sample = Math.max(-1, Math.min(1, channels[i][offset])); // clamp
            sample = (0.5 + sample < 0 ? sample * 32768 : sample * 32767) | 0; // scale to 16-bit signed int
            view.setInt16(pos, sample, true); // write 16-bit sample
            pos += 2;
        }
        offset++;
    }

    return new Blob([buffer], { type: "audio/wav" });

    function setUint16(data) { view.setUint16(pos, data, true); pos += 2; }
    function setUint32(data) { view.setUint32(pos, data, true); pos += 4; }
}

// --- Phase 2: Cloud Transcription Bridge (Via Node Gateway) ---
async function transcribeAudio(audioBlob, apiKey) {
    logToSystem('Sending audio to local Node Gateway...');

    const formData = new FormData();
    // Append the audio file
    formData.append('file', audioBlob, 'extracted_audio.wav');
    // Securely pass the API key to our own backend
    formData.append('apiKey', apiKey);

    try {
        const response = await fetch('http://localhost:3000/transcribe', {
            method: 'POST',
            body: formData
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || 'Local gateway request failed');
        }

        return data; // Returns the verbose_json payload from OpenAI
    } catch (error) {
        throw new Error(`Transcription Pipeline Error: ${error.message}`);
    }
}

// --- Helper Function: Slice AudioBuffer ---
function sliceAudioBuffer(audioBuffer, maxDurationSeconds = 600) { // 600s = 10 minutes
    const sampleRate = audioBuffer.sampleRate;
    const totalDuration = audioBuffer.duration;
    const channels = audioBuffer.numberOfChannels;
    const chunks = [];

    for (let startTime = 0; startTime < totalDuration; startTime += maxDurationSeconds) {
        const chunkDuration = Math.min(maxDurationSeconds, totalDuration - startTime);
        const frameCount = Math.ceil(chunkDuration * sampleRate);

        // Create an empty buffer for the chunk
        const chunkContext = new (window.AudioContext || window.webkitAudioContext)();
        const chunkBuffer = chunkContext.createBuffer(channels, frameCount, sampleRate);

        // Copy the specific time slice from the original buffer into the new chunk
        for (let channel = 0; channel < channels; channel++) {
            const originalData = audioBuffer.getChannelData(channel);
            const chunkData = chunkBuffer.getChannelData(channel);

            const startSample = Math.floor(startTime * sampleRate);
            const endSample = startSample + frameCount;

            chunkData.set(originalData.subarray(startSample, endSample));
        }

        chunks.push({
            buffer: chunkBuffer,
            timeOffset: startTime // We need this to correct the timestamps later
        });
    }

    return chunks;
}