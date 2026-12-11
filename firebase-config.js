// Firebase configuration for Pandharpur Yatra (Project: pandharpur-70991)
// Replace ONLY the two placeholder values (apiKey and appId) with the values
// from Firebase Console -> Project settings -> General -> Your apps -> Web app.

export const firebaseConfig = {
  apiKey: "PASTE_YOUR_API_KEY_HERE",
  authDomain: "pandharpur-70991.firebaseapp.com",
  projectId: "pandharpur-70991",
  storageBucket: "pandharpur-70991.firebasestorage.app",
  messagingSenderId: "998750705212",
  appId: "PASTE_YOUR_APP_ID_HERE"
};

export function isFirebaseConfigured() {
  return (
    firebaseConfig.apiKey &&
    !firebaseConfig.apiKey.includes("AIzaSyAC-PPaXI3_A1f2v04bOJbdK2azz3MAU14") &&
    firebaseConfig.appId &&
    !firebaseConfig.appId.includes("1:998750705212:web:f218ca316edf4274579539")
  );
}
