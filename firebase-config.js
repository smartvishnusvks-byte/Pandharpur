// Firebase configuration for Pandharpur Yatra (Project: pandharpur-70991)

export const firebaseConfig = {
  apiKey: "AIzaSyAC-PPaXI3_A1f2v04bOJbdK2azz3MAU14",
  authDomain: "pandharpur-70991.firebaseapp.com",
  projectId: "pandharpur-70991",
  storageBucket: "pandharpur-70991.firebasestorage.app",
  messagingSenderId: "998750705212",
  appId: "1:998750705212:web:f218ca316edf4274579539"
};

export function isFirebaseConfigured() {
  return (
    firebaseConfig.apiKey &&
    !firebaseConfig.apiKey.includes("AIzaSyAC-PPaXI3_A1f2v04bOJbdK2azz3MAU14") &&
    firebaseConfig.appId &&
    !firebaseConfig.appId.includes("1:998750705212:web:f218ca316edf4274579539")
  );
}