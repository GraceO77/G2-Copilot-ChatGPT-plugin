# G2 Voice Assistant

An Even Hub plugin for Even G2. Tap the temple to record, speak, then tap again to send. Choose **OpenAI** or **Microsoft 365 Copilot** in the companion view. The glasses show the first part of the answer. The companion view shows the transcript, complete answer and any Copilot sources.

## Local demo

Requires Node.js 22.12+ (or 24 LTS), npm and the Even Realities phone app for hardware testing. The desktop simulator also needs its platform runtime. On Linux, install WebKitGTK 4.1 if the simulator cannot load it.

1. Run `npm ci` and copy `.env.example` to `.env`.
2. Generate a random `PILOT_KEY` with `node -p "require('node:crypto').randomBytes(32).toString('hex')"` and put it in `.env`. Leave `DEMO_MODE=true`.
3. Run `npm start` and `npm run dev` in separate terminals. Vite forwards API requests to the local backend on port 8787.
4. Launch `npm run simulate -- http://localhost:5173` or generate a device QR code with `npx evenhub qr --url http://YOUR_LAN_IP:5173`. Use a trusted LAN, keep the phone on the same network, and scan from Even Hub Developer Mode. The LAN HTTP setup is for sample data only. Use HTTPS for real questions and credentials.
5. Enter the pilot key in the companion view. Pick either provider and tap the temple or simulator touchpad. Say a short question and tap again. The demo verifies the audio path and returns a labeled sample answer. It does not transcribe audio or call the providers. Recordings stop automatically after 15 seconds.

## OpenAI setup

Set `DEMO_MODE=false`, `OPENAI_API_KEY` and optionally `OPENAI_MODEL` on the backend. Use an approved OpenAI API project for work use. The server transcribes the 16 kHz WAV with `gpt-transcribe` and sends text to the Responses API. Requests set `store: false`. A ChatGPT Enterprise seat is separate from API project access. Workspace chats, custom GPTs and Company Knowledge are outside this integration.

## Microsoft 365 Copilot setup

- Confirm a Microsoft 365 Copilot add-on license and employer approval for this single-user preview pilot, including G2 display and Azure Speech processing.
- Register a **single-tenant Web application** in Microsoft Entra. Add the backend's exact `/auth/microsoft/callback` URL as a Web redirect URI. For a physical phone, use a reachable HTTPS origin. Localhost is only for sign-in in a browser on the same machine as the backend.
- Set `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, `MS_REDIRECT_URI` and `MS_USER_OBJECT_ID`. The last value is the Entra object ID of the one permitted work user. The backend checks it against Microsoft Graph after sign-in.
- Grant delegated Microsoft Graph permissions `Sites.Read.All`, `Mail.Read`, `People.Read.All`, `OnlineMeetingTranscript.Read.All`, `Chat.Read`, `ChannelMessage.Read.All`, and `ExternalItem.Read.All`. Also grant `User.Read` for the pilot's account check.
- Provision an approved Azure Speech resource and set `AZURE_SPEECH_REGION` and `AZURE_SPEECH_KEY`. Optionally change `AZURE_SPEECH_LANGUAGE` from `en-US`.
- Choose **Microsoft 365 Copilot** in the companion view and select **Connect Microsoft**. Open the sign-in link in the phone browser, finish sign-in, then return to Even Hub and select **Check connection**. The backend holds the delegated token in memory until it expires, is disconnected, or the server restarts.

Each question creates a fresh Copilot conversation, with Copilot web search grounding disabled. Answers may still cite internal sources. The Copilot Chat API uses Microsoft Graph beta and is suitable here for a pilot.

## Package and host

Set `VITE_BACKEND_URL` to the HTTPS backend origin and replace the placeholder network allowlist in `app.json` with that origin before building. Do not put secrets in Vite variables or the manifest. If the packaged WebView makes cross-origin requests, configure its exact origin in `ALLOWED_ORIGINS`. Add `null` only if device testing confirms an opaque origin is necessary for that private package. The pilot key remains mandatory.

```sh
npm run build
npx evenhub pack app.json dist --sdk-ver 0.0.16 -o g2-voice.ehpk
```

Run the backend behind HTTPS with `npm start`. Set `HOST` and `PORT` for the deployment. The backend also serves `dist` when present. Upload the package as an Even Hub private build to install it on the phone. Use a separate server and a unique pilot key for each work user. The server uses one in-memory Microsoft session, requires the pilot key for API calls, and does not write recordings or conversations to disk. Review hosting and provider retention separately.

## Checks and sources

Run `npm test` for WAV encoding, provider request/response fixtures, and authenticated HTTP demo uploads. Run `npm run build` to verify the browser bundle.

- [Even Hub quickstart](https://hub.evenrealities.com/docs/get-started/quickstart) and [G2 speech-to-text template](https://github.com/even-realities/evenhub-templates/tree/main/asr)
- [Copilot Chat API](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/api/ai-services/chat/overview) and [Azure short-audio transcription](https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-speech-to-text-short)
- [OpenAI file transcription](https://developers.openai.com/api/docs/guides/speech-to-text) and [Responses API](https://developers.openai.com/api/docs/guides/migrate-to-responses)
