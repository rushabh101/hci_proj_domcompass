# DOMCompass

DOMCompass is a Chrome extension that uses Gemini to help users find and navigate to relevant webpage elements from a natural-language task.

## Setup

1. Add your Gemini API key to `GEMINI_API_KEY` in `config.js`.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select this repository's root folder, which contains `manifest.json`.
4. Open a website, click the DOMCompass extension icon, enter a task, and click **Find on this page**.

No build step or dependency installation is required. After changing the configuration, reload the extension and refresh the webpage.
