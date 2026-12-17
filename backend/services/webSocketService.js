
const { WebSocketServer, WebSocket } = require("ws");
const GameSession = require("../models/GameSession");

let wss;

const getConnectedUserIds = (roomCode) => {
  const connectedIds = new Set();

  if (!wss) return connectedIds;

  wss.clients.forEach((client) => {
    if (
      client.readyState === WebSocket.OPEN &&
      client.roomCode === roomCode &&
      client.userId
    ) {
      connectedIds.add(client.userId);
    }
  });

  return connectedIds;
};

const broadcastToRoom = (roomCode, message) => {
  if (!wss) return;

  console.log("Broadcasting to room:", roomCode);

  wss.clients.forEach((client) => {
    if (
      client.readyState === WebSocket.OPEN &&
      client.roomCode === roomCode
    ) {
      client.send(JSON.stringify(message));
      console.log("Message sent to:", client.userId);
    }
  });
};

const transferGameMaster = async (session, connectedIds) => {
  const eligiblePlayer = session.players.find(
    (player) =>
      player.user.toString() !== session.gameMaster.toString() &&
      connectedIds.has(player.user.toString())
  );

  if (!eligiblePlayer) return null;

  const previousGameMaster = session.gameMaster.toString();

  let previousMaster = session.players.find(
    (player) => player.user.toString() === previousGameMaster
  );

  if (!previousMaster) {
    session.players.push({
      user: session.gameMaster,
      score: 0,
      connected: false
    });
  } else {
    previousMaster.connected = false;
  }

  eligiblePlayer.connected = true;
  session.gameMaster = eligiblePlayer.user;

  await session.save();

  broadcastToRoom(session.roomCode, {
    type: "GAME_MASTER_CHANGED",
    previousGameMaster,
    nextGameMaster: eligiblePlayer.user.toString(),
    message: "A new Game Master has taken over."
  });

  console.log(
    `Game Master changed from ${previousGameMaster} to ${eligiblePlayer.user}`
  );

  return eligiblePlayer.user;
};

const initializeWebSocket = (server) => {
  wss = new WebSocketServer({ server });

  wss.on("connection", (ws) => {
    console.log("New WebSocket connection");

    ws.on("message", async (data) => {
      try {
        const message = JSON.parse(data.toString());

        console.log("MESSAGE RECEIVED:", message);

        if (message.type === "JOIN_ROOM") {
          const { roomCode, userId } = message;

          if (
            typeof roomCode !== "string" ||
            !roomCode.trim() ||
            typeof userId !== "string" ||
            !userId.trim()
          ) {
            ws.send(JSON.stringify({
              type: "ERROR",
              message: "Room code and user ID are required"
            }));
            return;
          }

          ws.roomCode = roomCode.trim().toUpperCase();
          ws.userId = userId.trim();

          const session = await GameSession.findOne({
            roomCode: ws.roomCode
          });

          if (!session) {
            ws.send(JSON.stringify({
              type: "ERROR",
              message: "Game session not found"
            }));
            return;
          }

          const player = session.players.find(
            (item) => item.user.toString() === ws.userId
          );

          const isGameMaster =
            session.gameMaster.toString() === ws.userId;

          if (!player && !isGameMaster) {
            ws.send(JSON.stringify({
              type: "ERROR",
              message: "You are not a member of this game session"
            }));
            return;
          }

          if (player) {
            player.connected = true;
            await session.save();

            broadcastToRoom(ws.roomCode, {
              type: "PLAYER_RECONNECTED",
              userId: ws.userId,
              message: "A player has reconnected"
            });
          }

          ws.send(JSON.stringify({
            type: "ROOM_JOINED",
            roomCode: ws.roomCode
          }));

          console.log(`${ws.userId} joined room ${ws.roomCode}`);

          if (session.status === "paused") {
            const connectedIds = getConnectedUserIds(ws.roomCode);

            const gameMasterConnected = connectedIds.has(
              session.gameMaster.toString()
            );

            if (gameMasterConnected) {
              const { resumeActiveRound } = require(
                "../controllers/roundController"
              );

              await resumeActiveRound(session);
            } else {
              const newGameMaster = await transferGameMaster(
                session,
                connectedIds
              );

              if (newGameMaster) {
                const { resumeActiveRound } = require(
                  "../controllers/roundController"
                );

                await resumeActiveRound(session);
              }
            }
          }

          return;
        }

        if (message.type === "ROOM_MESSAGE") {
          if (
            !ws.roomCode ||
            typeof message.message !== "string" ||
            !message.message.trim()
          ) {
            ws.send(JSON.stringify({
              type: "ERROR",
              message: "Join a room and provide a valid message first"
            }));
            return;
          }

          console.log("ROOM MESSAGE RECEIVED:", message.message);

          broadcastToRoom(ws.roomCode, {
            type: "ROOM_MESSAGE",
            userId: ws.userId,
            message: message.message.trim()
          });

          return;
        }

        ws.send(JSON.stringify({
          type: "ERROR",
          message: "Unknown message type"
        }));

      } catch (error) {
        console.error("WebSocket message error:", error.message);

        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({
            type: "ERROR",
            message: "Invalid message format"
          }));
        }
      }
    });

    ws.on("close", async () => {
      console.log("WebSocket connection closed");

      try {
        if (!ws.roomCode || !ws.userId) return;

        const connectedIds = getConnectedUserIds(ws.roomCode);

        if (connectedIds.has(ws.userId)) return;

        const session = await GameSession.findOne({
          roomCode: ws.roomCode
        });

        if (!session) return;

        const player = session.players.find(
          (item) => item.user.toString() === ws.userId
        );

        const isGameMaster =
          session.gameMaster.toString() === ws.userId;

        if (!player && !isGameMaster) return;

        if (player) {
          player.connected = false;
        }

        session.players.forEach((item) => {
          item.connected = connectedIds.has(item.user.toString());
        });

        await session.save();

        broadcastToRoom(ws.roomCode, {
          type: "PLAYER_DISCONNECTED",
          userId: ws.userId,
          message: "A player has disconnected"
        });

        if (isGameMaster) {
          const newGameMaster = await transferGameMaster(
            session,
            connectedIds
          );

          if (!newGameMaster) {
            if (connectedIds.size === 0) {
              await GameSession.findByIdAndDelete(session._id);

              console.log(`Game session ${ws.roomCode} deleted`);

              broadcastToRoom(ws.roomCode, {
                type: "SESSION_DELETED",
                message: "The game session has ended because everyone left"
              });

              return;
            }

            const { pauseActiveRound } = require(
              "../controllers/roundController"
            );

            await pauseActiveRound(session);

            broadcastToRoom(ws.roomCode, {
              type: "GAME_PAUSED",
              message: "The game is paused until a Game Master is available."
            });
          }
        } else {
          const connectedPlayers = session.players.some(
            (item) =>
              item.connected &&
              item.user.toString() !== session.gameMaster.toString()
          );

          const gameMasterConnected = connectedIds.has(
            session.gameMaster.toString()
          );

          if (!connectedPlayers && !gameMasterConnected) {
            await GameSession.findByIdAndDelete(session._id);

            console.log(`Game session ${ws.roomCode} deleted`);

            broadcastToRoom(ws.roomCode, {
              type: "SESSION_DELETED",
              message: "The game session has ended because everyone left"
            });
          }
        }

      } catch (error) {
        console.error("Disconnection error:", error.message);
      }
    });

    ws.on("error", (error) => {
      console.error("WebSocket error:", error.message);
    });
  });

  return wss;
};

module.exports = {
  initializeWebSocket,
  broadcastToRoom
};
