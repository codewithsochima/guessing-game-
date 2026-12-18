
const User = require("../models/User");
const GameSession = require("../models/GameSession");

const generateRoomCode = () => {
  return Math.random().toString(36).substring(2, 8).toUpperCase();
};

const getConnectedPlayersCount = (gameSession) => {
  return gameSession.players.filter(
    (player) =>
      player.connected &&
      player.user &&
      player.user._id.toString() !==
        gameSession.gameMaster._id.toString()
  ).length;
};

exports.createGameSession = async (req, res) => {
  try {
    const { username } = req.body;

    if (typeof username !== "string" || !username.trim()) {
      return res.status(400).json({
        message: "Username is required",
      });
    }

    const user = await User.create({
      username: username.trim(),
    });

    let roomCode;
    let existingSession;

    do {
      roomCode = generateRoomCode();
      existingSession = await GameSession.findOne({ roomCode });
    } while (existingSession);

    const gameSession = await GameSession.create({
      roomCode,
      gameMaster: user._id,
      players: [],
      status: "waiting",
    });

    await gameSession.populate("gameMaster", "username");
    await gameSession.populate("players.user", "username");

    return res.status(201).json({
      message: "Game session created successfully",
      user,
      gameSession,
      connectedPlayers: 0,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to create game session",
      error: error.message,
    });
  }
};

exports.joinGameSession = async (req, res) => {
  try {
    const { username, roomCode, userId } = req.body;

    if (
      typeof roomCode !== "string" ||
      !roomCode.trim()
    ) {
      return res.status(400).json({
        message: "Room code is required",
      });
    }

    const gameSession = await GameSession.findOne({
      roomCode: roomCode.trim().toUpperCase(),
    })
      .populate("players.user", "username")
      .populate("gameMaster", "username");

    if (!gameSession) {
      return res.status(404).json({
        message: "Game session not found",
      });
    }

    // Returning player: reconnect using the existing user ID.
    if (userId) {
      const isGameMaster =
        gameSession.gameMaster._id.toString() === userId;

      const existingPlayer = gameSession.players.find(
        (player) =>
          player.user &&
          player.user._id.toString() === userId
      );

      if (!isGameMaster && !existingPlayer) {
        return res.status(403).json({
          message: "This user does not belong to this game session",
        });
      }

      if (gameSession.status === "ended") {
        return res.status(400).json({
          message: "This game session has ended",
        });
      }

      if (existingPlayer) {
        existingPlayer.connected = true;
        await gameSession.save();
      }

      await gameSession.populate("gameMaster", "username");
      await gameSession.populate("players.user", "username");

      const returningUser = isGameMaster
        ? gameSession.gameMaster
        : existingPlayer.user;

      return res.status(200).json({
        message: "Reconnected to game session successfully",
        user: returningUser,
        gameSession,
        connectedPlayers: getConnectedPlayersCount(gameSession),
        reconnected: true,
      });
    }

    // New players can only join a waiting session.
    if (
      typeof username !== "string" ||
      !username.trim()
    ) {
      return res.status(400).json({
        message: "Username is required",
      });
    }

    if (gameSession.status !== "waiting") {
      return res.status(400).json({
        message: "This game session is not accepting new players",
      });
    }

    const normalizedUsername = username.trim().toLowerCase();

    const existingUsernames = [
      gameSession.gameMaster.username,
      ...gameSession.players.map((player) => player.user.username),
    ];

    if (
      existingUsernames.some(
        (name) => name.toLowerCase() === normalizedUsername
      )
    ) {
      return res.status(409).json({
        message: "Username is already taken in this session",
      });
    }

    const user = await User.create({
      username: username.trim(),
    });

    gameSession.players.push({
      user: user._id,
      score: 0,
      connected: true,
    });

    await gameSession.save();

    await gameSession.populate("gameMaster", "username");
    await gameSession.populate("players.user", "username");

    return res.status(200).json({
      message: "Joined game session successfully",
      user,
      gameSession,
      connectedPlayers: getConnectedPlayersCount(gameSession),
      reconnected: false,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to join game session",
      error: error.message,
    });
  }
};

exports.getGameSession = async (req, res) => {
  try {
    const { roomCode } = req.params;

    const gameSession = await GameSession.findOne({
      roomCode: roomCode.toUpperCase(),
    })
      .populate("gameMaster", "username")
      .populate("players.user", "username");

    if (!gameSession) {
      return res.status(404).json({
        message: "Game session not found",
      });
    }

    const connectedPlayers = getConnectedPlayersCount(gameSession);

    return res.status(200).json({
      message: "Game session retrieved successfully",
      gameSession,
      connectedPlayers,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Failed to retrieve game session",
      error: error.message,
    });
  }
};
