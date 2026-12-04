# Idara Admin Panel

This is a standalone Firebase Hosting application. Its source, Firebase web configuration, dependencies, and build output are all inside this folder; it does not import files from the main app.

## Requirements

- Node.js 20 or newer and npm.
- The shared Firebase project with Email/Password and Google sign-in providers enabled, and Cloud Firestore enabled.
- The signed-in account UID must match the administrator UID allowed by Firestore Rules.

This design uses Firebase Authentication, Firestore, and Security Rules only. It does not call Cloud Functions and does not require the Blaze plan.

The web Firebase configuration is in `src/firebase.js`. Firebase web configuration identifies the project and is not an Admin SDK credential. Never put a service-account key in this folder.

New invitation codes use one uppercase English letter followed by six digits. Existing `INV-` codes remain redeemable.

When an invitation is redeemed, its authenticated email is saved for the administrator's user column. Previously redeemed invitations may not have an email recorded.

The main app and admin panel must both be listed in Firebase Authentication's authorized domains. Review the shared Firebase project's Security Rules before applying them; no Firebase changes have been deployed as part of this work.

## Install and run

From this directory:

```powershell
npm install
npm run dev
```

Open the local URL printed by Vite. Add the local and deployed domains to Firebase Authentication's authorized domains. The panel checks the administrator UID for its interface; Firestore Rules independently authorize every read and write.

## Build and preview

```powershell
npm run build
npm run preview
```

The deployable static site is generated in `dist`.

## Move this folder

Copy the entire `admin-panel` directory to another location or device. Run `npm install` there, then `npm run dev` or `npm run build`. It contains no imports from the parent app.

## Administrator identity

The administrator UID is configured in `src/firebase.js` and must match the UID allowed by the main application's Firestore Security Rules. If the administrator account changes, update the UID in the main app configuration and rules, then test the rules before publishing them.

## Emulator tests

The separate `security-tests` project tests Auth, Firestore, and Storage using Firebase Emulators. Install a supported Java runtime, then run `npm install` and `npm run test:emulator` from that folder; the test script obtains the Firebase CLI through `npx`.

## Deploy separately

1. Install and authenticate the Firebase CLI (`npm install -g firebase-tools`, then `firebase login`).
2. From this directory, create a separate Hosting site in the shared Firebase project:

   ```powershell
   firebase hosting:sites:create YOUR_UNIQUE_ADMIN_SITE_ID --project sall-8001c
   firebase target:apply hosting admin-panel YOUR_UNIQUE_ADMIN_SITE_ID --project sall-8001c
   ```

3. Build and deploy only this Hosting target:

   ```powershell
   npm run build
   firebase deploy --only hosting:admin-panel --project sall-8001c
   ```

This Hosting target is separate from the main application's site.
