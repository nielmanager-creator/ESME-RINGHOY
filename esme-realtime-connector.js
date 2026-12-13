// esme-realtime-connector.js
// Wired for ESME-RINGHOY (luxvoice-77903)

import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  FacebookAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  collection,
  query,
  orderBy,
  limit,
  onSnapshot,
  addDoc,
  runTransaction,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js";
import {
  getDatabase,
  ref,
  set,
  onDisconnect,
  onValue
} from "https://www.gstatic.com/firebasejs/11.6.0/firebase-database.js";

// Replace placeholder keys with your Web App config from Firebase Console -> luxvoice-77903
export const LUXVOICE_FIREBASE_CONFIG = {
  apiKey: "YOUR_FIREBASE_API_KEY",
  authDomain: "luxvoice-77903.firebaseapp.com",
  projectId: "luxvoice-77903",
  databaseURL: "https://luxvoice-77903-default-rtdb.firebaseio.com",
  storageBucket: "luxvoice-77903.appspot.com",
  messagingSenderId: "YOUR_MESSAGING_SENDER_ID",
  appId: "YOUR_APP_ID"
};

export const isFirebaseConfigured = () =>
  Boolean(
    LUXVOICE_FIREBASE_CONFIG.apiKey &&
    !LUXVOICE_FIREBASE_CONFIG.apiKey.includes("YOUR_FIREBASE_API_KEY")
  );

export const app = isFirebaseConfigured() ? initializeApp(LUXVOICE_FIREBASE_CONFIG) : null;
export const auth = app ? getAuth(app) : null;
export const db = app ? getFirestore(app) : null;
export const rtdb = app ? getDatabase(app) : null;

const ADMIN_EMAIL = "nielmanager@gmail.com";

// --- 1. PERMANENT ACCOUNT AUTH & PROFILE SYNC ---
export async function loginWithGoogle() {
  if (!auth) throw new Error("Firebase Web API key not configured yet.");
  const res = await signInWithPopup(auth, new GoogleAuthProvider());
  return res.user;
}

export async function loginWithFacebook() {
  if (!auth) throw new Error("Firebase Web API key not configured yet.");
  const res = await signInWithPopup(auth, new FacebookAuthProvider());
  return res.user;
}

export async function loginWithEmail(email, password) {
  if (!auth) throw new Error("Firebase Web API key not configured yet.");
  const res = await signInWithEmailAndPassword(auth, email, password);
  return res.user;
}

export async function registerWithEmail(email, password, displayName) {
  if (!auth) throw new Error("Firebase Web API key not configured yet.");
  const res = await createUserWithEmailAndPassword(auth, email, password);
  await ensurePermanentUserDoc(res.user, displayName);
  return res.user;
}

export async function logoutUser() {
  if (!auth) return;
  await signOut(auth);
}

async function ensurePermanentUserDoc(user, customName = "") {
  const userRef = doc(db, "users", user.uid);
  const snap = await getDoc(userRef);
  const isOwnerAdmin = (user.email || "").toLowerCase() === ADMIN_EMAIL;

  if (!snap.exists()) {
    const publicId = String(Math.floor(100000 + Math.random() * 900000));
    await setDoc(userRef, {
      uid: user.uid,
      publicId,
      email: user.email || "",
      displayName: customName || user.displayName || `User_${publicId}`,
      avatarUrl: user.photoURL || "",
      role: isOwnerAdmin ? "owner_admin" : "user",
      coins: 0,
      charm: 0,
      wealth: 0,
      vipLevel: 0,
      frameId: "normal",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  } else if (isOwnerAdmin && snap.data().role !== "owner_admin") {
    await updateDoc(userRef, { role: "owner_admin", updatedAt: serverTimestamp() });
  }
  return (await getDoc(userRef)).data();
}

export function observePermanentSession(onProfileUpdate) {
  if (!auth) {
    onProfileUpdate(null);
    return () => {};
  }
  let unsubProfile = null;

  return onAuthStateChanged(auth, async (user) => {
    if (unsubProfile) {
      unsubProfile();
      unsubProfile = null;
    }

    if (!user) {
      onProfileUpdate(null);
      return;
    }

    const profile = await ensurePermanentUserDoc(user);
    setupPresenceDisconnect(user.uid);

    unsubProfile = onSnapshot(doc(db, "users", user.uid), (snap) => {
      if (snap.exists()) {
        onProfileUpdate(snap.data());
      } else {
        onProfileUpdate(profile);
      }
    });
  });
}

// --- 2. PRESENCE & GHOST-SEAT CLEANUP (REALTIME DATABASE) ---
function setupPresenceDisconnect(uid) {
  if (!rtdb) return;
  const connectedRef = ref(rtdb, ".info/connected");
  const presenceRef = ref(rtdb, `presence/${uid}`);

  onValue(connectedRef, (snap) => {
    if (snap.val() === true) {
      onDisconnect(presenceRef).set({
        online: false,
        lastSeen: Date.now()
      });
      set(presenceRef, {
        online: true,
        lastSeen: Date.now()
      });
    }
  });
}

// --- 3. REALTIME ROOM SEATS, CHAT & GIFTS ---
export function connectRoomRealtime(roomId, currentProfile, rtcAdapter, callbacks = {}) {
  if (!db) return async () => {};
  const roomRef = doc(db, "rooms", roomId);

  const unsubRoom = onSnapshot(roomRef, (snap) => {
    if (!snap.exists()) return;
    const roomData = snap.data();
    callbacks.onRoomUpdate?.(roomData);
    callbacks.onSeatsUpdate?.(roomData.seats || {});
  });

  const chatQ = query(
    collection(db, "rooms", roomId, "messages"),
    orderBy("createdAt", "desc"),
    limit(60)
  );
  const unsubChat = onSnapshot(chatQ, (snap) => {
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() })).reverse();
    callbacks.onMessagesUpdate?.(list);
  });

  const giftQ = query(
    collection(db, "rooms", roomId, "gifts"),
    orderBy("createdAt", "desc"),
    limit(20)
  );
  const unsubGifts = onSnapshot(giftQ, (snap) => {
    const gifts = snap.docs.map((d) => ({ id: d.id, ...d.data() })).reverse();
    callbacks.onGiftsUpdate?.(gifts);
  });

  return async function disconnectRoom() {
    unsubRoom();
    unsubChat();
    unsubGifts();
    if (currentProfile?.uid) {
      await vacateAnySeat(roomId, currentProfile.uid, rtcAdapter);
    }
    await rtcAdapter?.leave?.();
  };
}

export async function claimSeat(roomId, seatNo, profile, rtcAdapter) {
  if (!db) return;
  const key = String(seatNo);
  const roomRef = doc(db, "rooms", roomId);

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(roomRef);
    if (!snap.exists()) throw new Error("Room not found");

    const seats = { ...(snap.data().seats || {}) };
    const target = seats[key];

    if (target?.locked) throw new Error("Seat is locked");
    if (target?.uid && target.uid !== profile.uid) {
      throw new Error("Seat is already taken");
    }

    for (const sKey of Object.keys(seats)) {
      if (seats[sKey]?.uid === profile.uid) {
        seats[sKey] = null;
      }
    }

    seats[key] = {
      uid: profile.uid,
      publicId: profile.publicId,
      name: profile.displayName,
      avatarUrl: profile.avatarUrl,
      frameId: profile.frameId || "normal",
      muted: false,
      locked: false
    };

    tx.update(roomRef, { seats });
  });

  await rtcAdapter?.setMicMuted?.(false);
}

export async function vacateAnySeat(roomId, uid, rtcAdapter) {
  if (!db) return;
  const roomRef = doc(db, "rooms", roomId);

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(roomRef);
    if (!snap.exists()) return;

    const seats = { ...(snap.data().seats || {}) };
    let changed = false;

    for (const sKey of Object.keys(seats)) {
      if (seats[sKey]?.uid === uid) {
        seats[sKey] = null;
        changed = true;
      }
    }

    if (changed) {
      tx.update(roomRef, { seats });
    }
  });

  await rtcAdapter?.setMicMuted?.(true);
}

export async function sendChatMessage(roomId, profile, text) {
  const clean = (text || "").trim();
  if (!db || !clean || !profile?.uid) return;

  await addDoc(collection(db, "rooms", roomId, "messages"), {
    uid: profile.uid,
    publicId: profile.publicId,
    name: profile.displayName,
    avatarUrl: profile.avatarUrl || "",
    vipLevel: profile.vipLevel || 0,
    text: clean,
    createdAt: serverTimestamp()
  });
}

export async function sendRoomGift(roomId, senderProfile, recipientUid, gift) {
  if (!db || !senderProfile?.uid || !gift?.cost) return;
  const senderRef = doc(db, "users", senderProfile.uid);
  const roomRef = doc(db, "rooms", roomId);

  await runTransaction(db, async (tx) => {
    // Firestore requires all reads BEFORE any writes
    const senderSnap = await tx.get(senderRef);
    if (!senderSnap.exists()) throw new Error("Sender profile missing");

    const recRef = recipientUid ? doc(db, "users", recipientUid) : null;
    const recSnap = recRef ? await tx.get(recRef) : null;
    const roomSnap = await tx.get(roomRef);

    const currentCoins = senderSnap.data().coins || 0;
    const totalCost = gift.cost * (gift.count || 1);
    if (currentCoins < totalCost) throw new Error("Insufficient coins");

    tx.update(senderRef, {
      coins: currentCoins - totalCost,
      wealth: (senderSnap.data().wealth || 0) + totalCost,
      updatedAt: serverTimestamp()
    });

    if (recRef && recSnap && recSnap.exists()) {
      const charmGain = Math.round(totalCost * (gift.charmRate || 1));
      tx.update(recRef, {
        charm: (recSnap.data().charm || 0) + charmGain,
        updatedAt: serverTimestamp()
      });
    }

    if (roomSnap.exists()) {
      tx.update(roomRef, {
        totalContribution: (roomSnap.data()?.totalContribution || 0) + totalCost
      });
    }
  });

  await addDoc(collection(db, "rooms", roomId, "gifts"), {
    senderUid: senderProfile.uid,
    senderName: senderProfile.displayName,
    recipientUid: recipientUid || null,
    giftId: gift.id,
    giftName: gift.name,
    count: gift.count || 1,
    cost: gift.cost * (gift.count || 1),
    createdAt: serverTimestamp()
  });
}
