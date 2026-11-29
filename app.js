
import { Chess } from
  "https://esm.sh/chess.js@1.0.0";

import {
  ref,
  get,
  set,
  onValue,
  runTransaction,
  onDisconnect
} from "https://www.gstatic.com/firebasejs/11.0.1/firebase-database.js";

import { db, guestLogin } from "./firebase-config.js";

const $ = id => document.getElementById(id);

const START_FEN =
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// ==============================
// STATE
// ==============================

let uid = null;
let username = "";
let roomCode = null;
let roomRef = null;
let roomData = null;

let selectedSquare = null;
let possibleMoves = [];

let currentGame = new Chess();

let unsubscribeRoom = null;
let disconnectAction = null;

let joining = false;
let leaving = false;

// ==============================
// PIECES
// ==============================

const pieceImages = {
  wk: "wK.png",
  wq: "wQ.png",
  wr: "wR.png",
  wb: "wB.png",
  wn: "wN.png",
  wp: "wP.png",

  bk: "bK.png",
  bq: "bQ.png",
  br: "bR.png",
  bb: "bB.png",
  bn: "bN.png",
  bp: "bP.png"
};

function pieceImage(piece) {
  const key = piece.color + piece.type;
  return "assets/pieces/" + pieceImages[key];
}

// ==============================
// AUTHENTICATION
// ==============================

async function login() {
  try {
    if (uid) return;

    const result = await guestLogin();
    uid = result.user.uid;

  } catch (error) {
    showMessage("Login gagal: " + error.message);
    throw error;
  }
}

// ==============================
// UI HELPERS
// ==============================

function showMessage(message) {
  $("message").textContent = message;
}

function showGame() {
  $("home").hidden = true;
  $("game").hidden = false;
}

function showHome() {
  $("home").hidden = false;
  $("game").hidden = true;
}

function showStatus(message) {
  $("gameStatus").textContent = message;
}

function getMyColor(data = roomData) {
  if (!data || !uid) return null;

  if (data.white?.uid === uid) return "w";
  if (data.black?.uid === uid) return "b";

  return null;
}

// ==============================
// DISCONNECT HANDLING
// ==============================

async function registerPresence(code) {
  const presenceRef = ref(
    db,
    `rooms/${code}/presence/${uid}`
  );

  disconnectAction = onDisconnect(presenceRef);

  await disconnectAction.remove();

  await set(presenceRef, true);
}

// ==============================
// CREATE ROOM
// ==============================

async function createRoom() {
  if (joining || leaving) return;

  try {
    username = $("username").value.trim();

    if (!username) {
      showMessage("Masukkan username dahulu.");
      return;
    }

    joining = true;
    await login();

    let code = null;
    let newRef = null;

    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = Math.random()
        .toString(36)
        .substring(2, 8)
        .toUpperCase();

      const candidateRef = ref(
        db,
        `rooms/${candidate}`
      );

      const result = await runTransaction(
        candidateRef,
        room => {
          if (room !== null) return;

          return {
            white: {
              uid,
              name: username
            },

            black: null,

            presence: {},

            fen: START_FEN,

            status: "waiting",

            lastMove: null,
            result: null,

            createdAt: Date.now()
          };
        }
      );

      if (result.committed) {
        code = candidate;
        newRef = candidateRef;
        break;
      }
    }

    if (!code) {
      showMessage("Gagal membuat room. Coba lagi.");
      return;
    }

    currentGame = new Chess();

    await registerPresence(code);

    enterRoom(code, newRef);

  } catch (error) {
    showMessage(
      "Gagal membuat room: " + error.message
    );
  } finally {
    joining = false;
  }
}

// ==============================
// JOIN ROOM - FIXED
// ==============================

async function joinRoom() {
  if (joining || leaving) return;

  let pendingDisconnect = null;
  let presenceRef = null;
  let blackRef = null;
  let joined = false;

  try {
    username = $("username").value.trim();

    const code = $("roomCode")
      .value.trim()
      .toUpperCase();

    if (!username || !code) {
      showMessage("Isi username dan kode room.");
      return;
    }

    joining = true;

    await login();

    const targetRef = ref(
      db,
      `rooms/${code}`
    );

    // Periksa room terlebih dahulu.
    const snapshot = await get(targetRef);

    if (!snapshot.exists()) {
      showMessage("Room tidak ditemukan.");
      return;
    }

    const existing = snapshot.val();

    if (
      existing.white?.uid === uid ||
      existing.black?.uid === uid
    ) {
      showMessage("Kamu sudah berada di room ini.");
      return;
    }

    if (existing.status !== "waiting") {
      showMessage("Room sedang dimainkan atau sudah selesai.");
      return;
    }

    // Slot Black harus benar-benar kosong.
    if (
      existing.black !== null &&
      existing.black !== undefined
    ) {
      showMessage("Slot Black sudah terisi.");
      return;
    }

    // Siapkan presence pemain.
    presenceRef = ref(
      db,
      `rooms/${code}/presence/${uid}`
    );

    pendingDisconnect = onDisconnect(presenceRef);

    await pendingDisconnect.remove();
    await set(presenceRef, true);

    // ==================================
    // FIX UTAMA:
    // TRANSAKSI HANYA PADA SLOT BLACK
    // ==================================

    blackRef = ref(
      db,
      `rooms/${code}/black`
    );

    const claimResult = await runTransaction(
      blackRef,
      currentBlack => {
        // Kalau sudah ada pemain Black,
        // batalkan transaksi.
        if (
          currentBlack !== null &&
          currentBlack !== undefined
        ) {
          return;
        }

        // Klaim slot Black.
        return {
          uid,
          name: username
        };
      }
    );

    if (!claimResult.committed) {
      await pendingDisconnect.cancel();
      await set(presenceRef, null);

      showMessage(
        "Slot Black baru saja diambil pemain lain. Coba room lain."
      );

      return;
    }

    // ==================================
    // UPDATE STATUS ROOM
    // ==================================

    try {
      await set(
        ref(db, `rooms/${code}/status`),
        "playing"
      );

    } catch (statusError) {
      // Jika status gagal diperbarui,
      // lepaskan kembali slot Black milik kita.

      await runTransaction(
        blackRef,
        currentBlack => {
          if (currentBlack?.uid === uid) {
            return null;
          }

          return;
        }
      );

      await pendingDisconnect.cancel();
      await set(presenceRef, null);

      throw statusError;
    }

    disconnectAction = pendingDisconnect;
    joined = true;

    currentGame = new Chess(
      existing.fen || START_FEN
    );

    enterRoom(code, targetRef);

  } catch (error) {
    // Bersihkan presence jika proses join gagal.
    if (!joined) {
      try {
        if (pendingDisconnect) {
          await pendingDisconnect.cancel();
        }

        if (presenceRef) {
          await set(presenceRef, null);
        }
      } catch (cleanupError) {
        console.error(
          "Presence cleanup error:",
          cleanupError
        );
      }
    }

    showMessage(
      "Gagal bergabung: " + error.message
    );

  } finally {
    joining = false;
  }
}

// ==============================
// ENTER ROOM
// ==============================

function enterRoom(code, targetRef = null) {
  if (unsubscribeRoom) {
    unsubscribeRoom();
    unsubscribeRoom = null;
  }

  roomCode = code;

  roomRef = targetRef || ref(
    db,
    `rooms/${code}`
  );

  $("roomLabel").textContent =
    "ROOM " + code;

  selectedSquare = null;
  possibleMoves = [];

  showGame();

  unsubscribeRoom = onValue(
    roomRef,

    snapshot => {
      if (!snapshot.exists()) {
        roomData = null;

        showStatus("Room tidak tersedia.");

        return;
      }

      roomData = snapshot.val();

      if (roomData.fen) {
        try {
          currentGame.load(roomData.fen);
        } catch (error) {
          showStatus("Data permainan tidak valid.");
          return;
        }
      }

      if (!getMyColor()) {
        showStatus("Kamu tidak lagi berada di room ini.");
        return;
      }

      renderGame();
    },

    error => {
      showStatus(
        "Koneksi gagal: " + error.message
      );
    }
  );
}

// ==============================
// RENDER CHESS BOARD
// ==============================

function renderBoard() {
  const board = $("board");

  board.innerHTML = "";

  if (!roomData) return;

  const boardArray = currentGame.board();

  const isBlack = getMyColor() === "b";

  const lastMove = roomData.lastMove || null;

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {

      const actualRow = isBlack
        ? 7 - row
        : row;

      const actualCol = isBlack
        ? 7 - col
        : col;

      const position =
        "abcdefgh"[actualCol] +
        (8 - actualRow);

      const square = document.createElement("button");

      square.type = "button";

      square.className =
        "square " +
        (
          (actualRow + actualCol) % 2 === 0
            ? "light"
            : "dark"
        );

      const piece =
        boardArray[actualRow][actualCol];

      if (selectedSquare === position) {
        square.classList.add("selected");
      }

      if (
        lastMove &&
        (
          lastMove.from === position ||
          lastMove.to === position
        )
      ) {
        square.classList.add("last-move");
      }

      const possible = possibleMoves.find(
        move => move.to === position
      );

      if (possible) {
        square.classList.add(
          piece ? "capture" : "possible"
        );
      }

      if (
        currentGame.isCheck() &&
        piece?.type === "k" &&
        piece.color === currentGame.turn()
      ) {
        square.classList.add("in-check");
      }

      if (piece) {
        const image = document.createElement("img");

        image.src = pieceImage(piece);

        image.alt =
          (piece.color === "w" ? "White " : "Black ") +
          piece.type;

        image.draggable = false;

        image.onerror = () => {
          image.remove();

          square.textContent =
            piece.color === "w"
              ? "♔"
              : "♚";
        };

        square.appendChild(image);
      }

      square.addEventListener(
        "click",
        () => handleSquareClick(position)
      );

      board.appendChild(square);
    }
  }
}

// ==============================
// SQUARE INTERACTION
// ==============================

function handleSquareClick(position) {
  if (
    !roomData ||
    roomData.status !== "playing"
  ) {
    return;
  }

  const myColor = getMyColor();

  if (!myColor) return;

  if (currentGame.turn() !== myColor) {
    return;
  }

  const piece = currentGame.get(position);

  if (!selectedSquare) {
    if (piece && piece.color === myColor) {
      selectedSquare = position;

      possibleMoves = currentGame.moves({
        square: position,
        verbose: true
      });

      renderBoard();
    }

    return;
  }

  if (piece && piece.color === myColor) {
    selectedSquare = position;

    possibleMoves = currentGame.moves({
      square: position,
      verbose: true
    });

    renderBoard();

    return;
  }

  const from = selectedSquare;
  const to = position;

  selectedSquare = null;
  possibleMoves = [];

  renderBoard();

  makeMove(from, to);
}

// ==============================
// MAKE MOVE
// ==============================

async function makeMove(from, to) {
  try {
    if (!roomRef) return;

    const result = await runTransaction(
      roomRef,

      room => {
        if (
          !room ||
          room.status !== "playing"
        ) {
          return;
        }

        const myColor =
          room.white?.uid === uid
            ? "w"
            : room.black?.uid === uid
              ? "b"
              : null;

        if (!myColor) return;

        const game = new Chess(room.fen);

        if (game.turn() !== myColor) {
          return;
        }

        try {
          const move = game.move({
            from,
            to,
            promotion: "q"
          });

          if (!move) return;

          room.fen = game.fen();

          room.lastMove = {
            from,
            to,
            san: move.san
          };

          if (game.isGameOver()) {
            room.status = "finished";

            if (game.isCheckmate()) {
              room.result =
                myColor === "w"
                  ? "White wins"
                  : "Black wins";
            } else {
              room.result = "Draw";
            }
          }

          return room;

        } catch {
          return;
        }
      }
    );

    if (!result.committed) {
      showStatus("Langkah tidak diterima.");
    }

  } catch (error) {
    showStatus(
      "Error: " + error.message
    );
  }
}

// ==============================
// RENDER GAME INFORMATION
// ==============================

function renderGame() {
  if (!roomData) return;

  const myColor = getMyColor();

  const isWhite = myColor === "w";

  $("myName").textContent =
    isWhite
      ? roomData.white?.name || username
      : roomData.black?.name || username;

  $("opponent").textContent =
    isWhite
      ? roomData.black?.name || "Waiting opponent..."
      : roomData.white?.name || "Waiting opponent...";

  $("myColor").textContent =
    isWhite ? "WHITE" : "BLACK";

  $("opponentColor").textContent =
    isWhite ? "BLACK" : "WHITE";

  renderBoard();

  if (roomData.status === "waiting") {
    showStatus("Menunggu pemain kedua...");
    return;
  }

  if (roomData.status === "finished") {
    showStatus(
      roomData.result || "Game selesai."
    );

    return;
  }

  const myTurn =
    currentGame.turn() === myColor;

  showStatus(
    myTurn
      ? "Giliran kamu!"
      : "Menunggu lawan..."
  );
}

// ==============================
// COPY ROOM CODE
// ==============================

$("copyBtn").addEventListener(
  "click",
  async () => {
    if (!roomCode) return;

    try {
      await navigator.clipboard.writeText(
        roomCode
      );

      showStatus("Kode room berhasil disalin!");

    } catch {
      showStatus(
        "Kode room: " + roomCode
      );
    }
  }
);

// ==============================
// LEAVE ROOM
// ==============================

async function leaveRoom() {
  if (leaving) return;

  if (!roomRef || !roomCode) {
    showHome();
    return;
  }

  leaving = true;

  const oldRef = roomRef;
  const oldCode = roomCode;
  const myColor = getMyColor();

  try {
    if (disconnectAction) {
      await disconnectAction.cancel();
      disconnectAction = null;
    }

    const presenceRef = ref(
      db,
      `rooms/${oldCode}/presence/${uid}`
    );

    await set(presenceRef, null);

    const result = await runTransaction(
      oldRef,

      room => {
        if (!room) return;

        if (room.white?.uid === uid) {
          return null;
        }

        if (room.black?.uid === uid) {
          room.black = null;

          room.status = "waiting";

          room.fen = START_FEN;

          room.lastMove = null;
          room.result = null;

          if (room.presence) {
            delete room.presence[uid];
          }

          return room;
        }

        return room;
      }
    );

    if (!result.committed) {
      showMessage(
        "Room sudah berubah. Tampilan tetap ditutup."
      );
    }

  } catch (error) {
    showMessage(
      "Gagal memperbarui room: " + error.message
    );

  } finally {
    if (unsubscribeRoom) {
      unsubscribeRoom();
      unsubscribeRoom = null;
    }

    roomRef = null;
    roomCode = null;
    roomData = null;

    selectedSquare = null;
    possibleMoves = [];

    currentGame = new Chess();

    showHome();

    if (myColor === "b") {
      showMessage(
        "Kamu keluar. Slot Black sudah dikosongkan."
      );
    } else {
      showMessage(
        "Kamu keluar dari room."
      );
    }

    leaving = false;
  }
}

$("leaveBtn").addEventListener(
  "click",
  leaveRoom
);

// ==============================
// BUTTON EVENTS
// ==============================

$("createBtn").addEventListener(
  "click",
  createRoom
);

$("joinBtn").addEventListener(
  "click",
  joinRoom
);

// Enter key support.

$("roomCode").addEventListener(
  "keydown",
  event => {
    if (event.key === "Enter") {
      joinRoom();
    }
  }
);

$("username").addEventListener(
  "keydown",
  event => {
    if (event.key === "Enter") {
      createRoom();
    }
  }
);
