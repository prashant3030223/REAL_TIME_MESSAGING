# Android and iOS builds

Connect Sphere uses the existing React/Vite app in `apps/web` as its Capacitor web bundle. The Express/PostgreSQL backend, routes, database, Docker image, Compose stack, and Render deployment remain unchanged. The native projects are generated in `android/` and `ios/`.

## Requirements and native project generation

- Node.js 22.12 or newer (Capacitor 8 is selected to match this repository's Node 22 baseline).
- Native builds are configured for Codemagic. Local Android builds require Android SDK/JDK setup; local iOS builds require macOS, Xcode, and Apple signing. Neither is required to edit the web app or run cloud builds.
- Capacitor's app ID is `com.connectsphere.app`; no pre-existing native identifiers were found. Treat this identifier as permanent once published.

The generated native projects and Connect Sphere icons/splash resources are checked in. After changing frontend code or native plugins:

```sh
npm ci
npm run build:mobile
```

Set `VITE_API_BASE_URL` to the public HTTPS origin of the existing API before running the native build. The value is a public endpoint, not a credential. The mobile build intentionally fails if it is missing or is non-HTTPS outside localhost. `npm run build:web`, the regular web application, and the existing Docker/Render builds do not require this value.

When regenerating Capacitor app icons or splash screens, run `npm run cap:assets`; it uses the existing `apps/web/public/icon.svg` branding source and writes generated resources into the native projects. Do not edit the generated `assets/` working directory.

## Backend and authentication configuration

The bundled frontend sends REST calls and secure WebSocket traffic to `VITE_API_BASE_URL`; it does not use Capacitor `server.url`. Native sign-in continues to use the backend's HttpOnly session cookie, with `SameSite=None; Secure` only for the exact Capacitor WebView origins. Browser sessions remain `SameSite=Strict`.

Configure the backend's existing `CORS_ORIGIN` variable to contain the native origins, plus any separate browser origin that needs cross-origin access:

```text
CORS_ORIGIN=https://localhost,capacitor://localhost
```

Set `CORS_ORIGIN` in the Render dashboard as well; the Render Blueprint declares it as a manually configured variable because the production web origin depends on deployment. Use exact origins only. Production rejects cookie-authenticated state-changing requests with a missing or untrusted `Origin`, and the WebSocket handshake requires a same-origin, configured, or recognized Capacitor origin.

Use the deployed HTTPS API origin for native builds. Verify that TLS is valid and that the server permits credentialed requests from both origins. WebSocket connections use `wss://` against the same API host and authenticate with the session cookie. If attachments are stored in R2, configure that bucket's CORS policy for the required upload methods and headers; R2 credentials remain backend-only.

The native project includes microphone/camera permissions for existing calls and media capture, native share/haptics, keyboard resizing, status bar/splash handling, lifecycle reconnect, Android hardware back handling, and a `connectsphere://` custom URL scheme. Domain-based Universal Links / Android App Links are not configured because the app's public link domain and association files have not been established.

## Codemagic workflows

`codemagic.yaml` defines an Android release workflow that exports signed APK and AAB files, and an iOS workflow that exports a signed IPA. Both run the repository's typecheck and test suite before packaging.

1. Add the repository to Codemagic and enable `codemagic.yaml`.
2. Create the Codemagic variable group `connectsphere-mobile`; set `VITE_API_BASE_URL` to the production API HTTPS origin and `VITE_ONESIGNAL_APP_ID` to the public OneSignal App ID. For Android push, store the base64-encoded contents of Firebase's `google-services.json` as `GOOGLE_SERVICES_JSON_BASE64`; the Android release workflow writes it to `android/app/google-services.json` without printing it.
3. Upload an Android upload keystore under **Code signing identities → Android keystores**, with reference name `connectsphere_android_release`. Keep a secure backup of the keystore; Google Play updates must continue using the same key.
4. In OneSignal, configure Android with the same Firebase project/service account and configure iOS with an APNs authentication key. Enable Push Notifications for `com.connectsphere.app` in the Apple Developer account and regenerate the App Store provisioning profile with that capability before uploading it to Codemagic.
5. For iOS, enroll in the Apple Developer Program, register `com.connectsphere.app`, create an App Store Connect API integration, and add matching Apple Distribution certificate and App Store provisioning profile in Codemagic. The workflow requests an App Store profile and applies it with `xcode-project use-profiles`.
6. Run the `android-release` or `ios-release` workflow. Download APK/AAB/IPA artifacts from Codemagic. Incremental Android/iOS build numbers are supplied by Codemagic's `BUILD_NUMBER`.

Configure the backend in Render with `ONESIGNAL_APP_ID` and `ONESIGNAL_REST_API_KEY`. Keep the REST API key server-side; never add it to a `VITE_*` variable or mobile bundle. The app associates each signed-in device with its backend user ID, and the backend uses that ID to target message and incoming-call notifications. The app asks for push permission only when the user enables notifications in Security settings.

For BrowserStack App Live, upload the signed APK or an installable Ad Hoc-signed IPA. Test login/logout, registration, chat history and live delivery, reconnection after network changes, uploads, call/microphone/camera permissions, keyboard/safe-area layout, app resume, deep links, and notification behavior on real devices.

## Existing features and boundaries

The frontend already implements direct and group chat, WebSocket events, message status/reactions/edit/delete/scheduling/disappearing timers, attachments, voice messages, presence, typing, read receipts, chat search, profiles/privacy, calls, and browser push. Capacitor preserves those existing flows; this work does not replace them with new chat logic.

Native Android and iOS push use the OneSignal Capacitor SDK and server-side OneSignal delivery. Existing Web Push/VAPID remains available for supported browsers. OneSignal delivery requires the OneSignal App ID in the mobile build, the REST API key in Render, Firebase configuration for Android, and APNs credentials plus a push-capable provisioning profile for iOS. Without these dashboard/build credentials, the SDK and backend cannot deliver native notifications. Biometric sign-in is also not wired to the existing session model; the current App Lock/PIN behavior is preserved and is not represented as biometric authentication.

The app's web bundle is offline-capable as a local shell, but server-dependent sign-in, messaging, uploads, and calls still require a network connection. Existing browser service-worker caching and web push are disabled inside the native WebView.

## Verification commands

```sh
npm run typecheck
npm test
npm run build
VITE_API_BASE_URL=https://api.example.com VITE_ONESIGNAL_APP_ID=00000000-0000-4000-8000-000000000001 npm run build:mobile
npx cap doctor
```

`cap sync` and project generation can be checked without Android Studio or Xcode. Producing or installing native binaries still needs a cloud builder or the corresponding platform toolchain. This environment has Java but no configured Android SDK and no Xcode, so native Gradle/Xcode compilation and physical-device validation must be done in Codemagic/BrowserStack.
