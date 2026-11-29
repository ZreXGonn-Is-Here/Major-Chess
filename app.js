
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
  if (!data) return null;

  if (data.white?.uid === uid) return "w";

  if (data.black?.uid === uid) return "b";

  return null;
}

// ==============================
// CREATE ROOM
// ==============================

async function createRoom() {
  try {
    username = $("username").value.trim();

    if (!username) {
      showMessage("Masukkan username dahulu.");
      return;
    }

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

      const snapshot = await get(candidateRef);

      if (!snapshot.exists()) {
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
    showMessage(
      "Gagal membuat room: " + error.message
    );
  }
}

// ==============================
// JOIN ROOM
// ==============================

async function joinRoom() {
  try {
    username = $("username").value.trim();

    const code = $("roomCode")
      .value.trim()
      .toUpperCase();

    if (!username || !code) {
      showMessage("Isi username dan kode room.");
      return;
    }

    await login();

    const targetRef = ref(
      db,
      `rooms/${code}`
    );

    const snapshot = await get(targetRef);

    if (!snapshot.exists()) {
      showMessage("Room tidak ditemukan.");
      return;
    }

    const data = snapshot.val();

    if (
      data.white?.uid === uid ||
      data.black?.uid === uid
    ) {
      showMessage("Kamu sudah berada di room ini.");
      return;
    }

    if (data.black || data.status !== "waiting") {
      showMessage("Room sudah penuh atau tidak tersedia.");
      return;
    }

    // Transaksi mengunci slot Black dan
    // mengubah status secara bersamaan.

    const result = await runTransaction(
      targetRef,
      room => {
        if (
          !room ||
          room.black ||
          room.status !== "waiting"
        ) {
          return;
        }

        room.black = {
          uid,
          name: username
        };

        room.status = "playing";

        return room;
      }
    );

    if (!result.committed) {
      showMessage(
        "Room baru saja penuh. Coba room lain."
      );
      return;
    }

    enterRoom(code);

  } catch (error) {
    showMessage(
      "Gagal bergabung: " + error.message
    );
  }
}

// ==============================
// ENTER ROOM
// ==============================

function enterRoom(code) {
  if (roomRef) {
    off(roomRef);
  }

  roomCode = code;

  roomRef = ref(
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
        showStatus("Room tidak tersedia.");
        return;
      }

      roomData = snapshot.val();

      if (roomData.fen) {
        currentGame.load(roomData.fen);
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

  const checkedKing = currentGame.isCheck()
    ? currentGame.turn() === "w"
      ? currentGame.board().flat().findIndex(
          piece => piece?.type === "k" &&
          piece.color === "w"
        )
      : currentGame.board().flat().findIndex(
          piece => piece?.type === "k" &&
          piece.color === "b"
        )
    : -1;

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {

      // Perspektif Black dibalik 180 derajat.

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

      // Highlight selected square.

      if (selectedSquare === position) {
        square.classList.add("selected");
      }

      // Highlight last move.

      if (
        lastMove &&
        (
          lastMove.from === position ||
          lastMove.to === position
        )
      ) {
        square.classList.add("last-move");
      }

      // Highlight possible moves.

      const possible = possibleMoves.find(
        move => move.to === position
      );

      if (possible) {
        square.classList.add(
          piece ? "capture" : "possible"
        );
      }

      // King in check.

      if (
        currentGame.isCheck() &&
        piece?.type === "k" &&
        piece.color === currentGame.turn()
      ) {
        square.classList.add("in-check");
      }

      // Render piece image.

      if (piece) {
        const image = document.createElement("img");

        image.src = pieceImage(piece);

        image.alt =
          piece.color === "w"
            ? "White " + piece.type
            : "Black " + piece.type;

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

  // Select a piece.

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

  // Select another friendly piece.

  if (piece && piece.color === myColor) {
    selectedSquare = position;

    possibleMoves = currentGame.moves({
      square: position,
      verbose: true
    });

    renderBoard();

    return;
  }

  // Try to move.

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

  // Player names.

  $("myName").textContent =
    isWhite
      ? roomData.white?.name || username
      : roomData.black?.name || username;

  $("opponent").textContent =
    isWhite
      ? roomData.black?.name || "Waiting opponent..."
      : roomData.white?.name || "Waiting opponent...";

  // Correct player colors.

  $("myColor").textContent =
    isWhite ? "WHITE" : "BLACK";

  $("opponentColor").textContent =
    isWhite ? "BLACK" : "WHITE";

  // Render board.

  renderBoard();

  // Match status.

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

$("leaveBtn").addEventListener(
  "click",
  () => {
    if (roomRef) {
      off(roomRef);
    }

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

    showMessage(
      "Kamu keluar dari tampilan game."
    );
  }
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
