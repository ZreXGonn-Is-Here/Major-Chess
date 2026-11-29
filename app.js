
import { Chess } from
  "https://esm.sh/chess.js@1.0.0";

import {
  ref,
  get,
  set,
  onValue,
  runTransaction,
  off
} from "https://www.gstatic.com/firebasejs/11.0.1/firebase-database.js";

import { db, guestLogin } from "./firebase-config.js";

const $ = id => document.getElementById(id);

let uid = null;
let username = "";
let roomCode = null;
let roomRef = null;
let roomData = null;
let selectedSquare = null;
let currentGame = new Chess();

const pieces = {
  w: {
    k: "♔", q: "♕", r: "♖",
    b: "♗", n: "♘", p: "♙"
  },
  b: {
    k: "♚", q: "♛", r: "♜",
    b: "♝", n: "♞", p: "♟"
  }
};

// Login sebagai guest
async function login() {
  try {
    const result = await guestLogin();
    uid = result.user.uid;
  } catch (error) {
    showMessage("Login gagal: " + error.message);
    throw error;
  }
}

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

// Membuat room
async function createRoom() {
  try {
    username = $("username").value.trim();

    if (!username) {
      showMessage("Masukkan username dahulu.");
      return;
    }

    await login();

    let code;
    let newRef;

    for (let attempt = 0; attempt < 5; attempt++) {
      code = Math.random().toString(36)
        .substring(2, 8).toUpperCase();

      newRef = ref(db, `rooms/${code}`);

      const snapshot = await get(newRef);

      if (!snapshot.exists()) break;

      code = null;
    }

    if (!code) {
      showMessage("Gagal membuat room. Coba lagi.");
      return;
    }

    await set(newRef, {
      white: {
        uid,
        name: username
      },
      black: null,
      fen: currentGame.fen(),
      status: "waiting",
      createdAt: Date.now()
    });

    enterRoom(code);

  } catch (error) {
    showMessage("Gagal membuat room: " + error.message);
  }
}

// Bergabung ke room
async function joinRoom() {
  try {
    username = $("username").value.trim();
    const code = $("roomCode").value.trim().toUpperCase();

    if (!username || !code) {
      showMessage("Isi username dan kode room.");
      return;
    }

    await login();

    const targetRef = ref(db, `rooms/${code}`);
    const snapshot = await get(targetRef);

    if (!snapshot.exists()) {
      showMessage("Room tidak ditemukan.");
      return;
    }

    const data = snapshot.val();

    if (data.white?.uid === uid || data.black?.uid === uid) {
      showMessage("Kamu sudah berada di room ini.");
      return;
    }

    if (data.black || data.status !== "waiting") {
      showMessage("Room sudah penuh atau tidak tersedia.");
      return;
    }

    const blackRef = ref(db, `rooms/${code}/black`);

    const result = await runTransaction(blackRef, currentBlack => {
      if (currentBlack !== null) return;

      return {
        uid,
        name: username
      };
    });

    if (!result.committed) {
      showMessage("Room baru saja penuh. Coba room lain.");
      return;
    }

    await set(ref(db, `rooms/${code}/status`), "playing");

    enterRoom(code);

  } catch (error) {
    showMessage("Gagal bergabung: " + error.message);
  }
}

// Masuk ke room
function enterRoom(code) {
  roomCode = code;
  roomRef = ref(db, `rooms/${code}`);

  $("roomLabel").textContent = "ROOM " + code;

  showGame();

  onValue(roomRef, snapshot => {
    if (!snapshot.exists()) {
      showMessage("Room tidak tersedia.");
      return;
    }

    roomData = snapshot.val();

    if (roomData.fen) {
      currentGame.load(roomData.fen);
    }

    renderGame();
  });
}

// Menggambar papan dengan perspektif pemain
function renderBoard() {
  const board = $("board");
  board.innerHTML = "";

  const boardArray = currentGame.board();
  const isBlack = roomData?.black?.uid === uid;

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {

      const actualRow = isBlack ? 7 - row : row;
      const actualCol = isBlack ? 7 - col : col;

      const square = document.createElement("button");

      const file = "abcdefgh"[actualCol];
      const rank = 8 - actualRow;
      const position = file + rank;

      square.className =
        "square " + ((actualRow + actualCol) % 2 === 0
          ? "light" : "dark");

      const piece = boardArray[actualRow][actualCol];

      if (piece) {
        square.textContent =
          pieces[piece.color][piece.type];
      }

      if (selectedSquare === position) {
        square.style.outline = "3px solid #d5a94e";
        square.style.outlineOffset = "-3px";
      }

      square.addEventListener("click", () => {
        handleSquareClick(position);
      });

      board.appendChild(square);
    }
  }
}

// Klik kotak papan
function handleSquareClick(position) {
  if (!roomData || roomData.status !== "playing") return;

  const myColor =
    roomData.white?.uid === uid ? "w" :
    roomData.black?.uid === uid ? "b" : null;

  if (!myColor || currentGame.turn() !== myColor) return;

  const piece = currentGame.get(position);

  if (!selectedSquare) {
    if (piece && piece.color === myColor) {
      selectedSquare = position;
      renderBoard();
    }
    return;
  }

  if (piece && piece.color === myColor) {
    selectedSquare = position;
    renderBoard();
    return;
  }

  makeMove(selectedSquare, position);
  selectedSquare = null;
  renderBoard();
}

// Memproses langkah melalui transaksi
async function makeMove(from, to) {
  try {
    const result = await runTransaction(roomRef, room => {
      if (!room || room.status !== "playing") return;

      const myColor =
        room.white?.uid === uid ? "w" :
        room.black?.uid === uid ? "b" : null;

      if (!myColor) return;

      const game = new Chess(room.fen);

      if (game.turn() !== myColor) return;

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
            room.result = myColor === "w"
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
    });

    if (!result.committed) {
      $("gameStatus").textContent =
        "Langkah tidak diterima.";
    }

  } catch (error) {
    $("gameStatus").textContent =
      "Error: " + error.message;
  }
}

// Memperbarui tampilan
function renderGame() {
  const isWhite = roomData.white?.uid === uid;

  // PERBAIKAN LABEL WARNA PEMAIN
  $("myColor").textContent =
    isWhite ? "WHITE" : "BLACK";

  $("opponentColor").textContent =
    isWhite ? "BLACK" : "WHITE";

  $("myName").textContent = username;

  $("opponent").textContent =
    isWhite
      ? roomData.black?.name || "Waiting opponent..."
      : roomData.white?.name || "Waiting opponent...";

  renderBoard();

  if (roomData.status === "waiting") {
    $("gameStatus").textContent =
      "Menunggu pemain kedua...";
    return;
  }

  if (roomData.status === "finished") {
    $("gameStatus").textContent =
      roomData.result || "Game selesai.";
    return;
  }

  const myTurn =
    currentGame.turn() === (isWhite ? "w" : "b");

  $("gameStatus").textContent =
    myTurn ? "Giliran kamu!" : "Menunggu lawan...";
}

// Tombol salin kode
$("copyBtn").addEventListener("click", async () => {
  if (!roomCode) return;

  try {
    await navigator.clipboard.writeText(roomCode);
    $("gameStatus").textContent = "Kode room disalin!";
  } catch {
    $("gameStatus").textContent =
      "Kode room: " + roomCode;
  }
});

// Keluar dari tampilan game
$("leaveBtn").addEventListener("click", () => {
  if (roomRef) off(roomRef);

  roomRef = null;
  roomCode = null;
  roomData = null;
  selectedSquare = null;
  currentGame = new Chess();

  showHome();
  showMessage("Kamu keluar dari tampilan game.");
});

$("createBtn").addEventListener("click", createRoom);
$("joinBtn").addEventListener("click", joinRoom);
