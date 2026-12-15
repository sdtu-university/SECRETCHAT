export const firebaseConfig = {
  apiKey: "AIzaSyD0uXKLI2WPqLK3eK1Zf1z8msbpGYueXRs",
  authDomain: "cal-chat-7e525.firebaseapp.com",
  databaseURL: "https://cal-chat-7e525-default-rtdb.firebaseio.com",
  projectId: "cal-chat-7e525",
  storageBucket: "cal-chat-7e525.firebasestorage.app",
  messagingSenderId: "294728715980",
  appId: "1:294728715980:web:8867a0e636e84ffac3bc69",
  measurementId: "G-J03L4M4P8N"
};

export function isFirebaseConfigured() {
  return (
    firebaseConfig.apiKey &&
    !firebaseConfig.apiKey.includes("YOUR_") &&
    firebaseConfig.databaseURL &&
    !firebaseConfig.databaseURL.includes("YOUR_")
  );
}
