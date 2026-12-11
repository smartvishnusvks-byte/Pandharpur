# Pandharpur Yatra — Tour Operator Web App (PWA)

Devotional, offline-capable Progressive Web App for managing a 20-member Pandharpur Yatra with Firebase Firestore cloud sync and GitHub Pages hosting.

## Quick Setup

1. **Edit `firebase-config.js`**: Paste your `apiKey` and `appId` from Firebase Console → Project Settings → General → Your apps (Web app). (`projectId: "pandharpur-70991"` and `messagingSenderId: "998750705212"` are already pre-filled.)
2. **Firebase Console**:
   - Enable **Authentication → Email/Password** and add your operator email & password under **Users**.
   - Create a **Firestore Database** in Production mode and publish these rules:
     ```
     rules_version = '2';
     service cloud.firestore {
       match /databases/{database}/documents {
         match /{document=**} {
           allow read, write: if request.auth != null;
         }
       }
     }
     ```
3. **Upload to GitHub**: Upload all files in this folder to your GitHub repository root, then go to **Settings → Pages → Branch: `main` (`/root`) → Save**.
4. **Install as PWA**: Open your GitHub Pages URL on your phone browser and tap **Add to Home Screen** (Android Chrome / iOS Safari).

॥ श्री विठ्ठल रखुमाई ॥
