
const GameSession = require("../models/GameSession");
const Round = require("../models/Round");
const User = require("../models/User");
const { broadcastToRoom } = require("../services/webSocketService");

const timers = new Map();

const normalizeAnswer = (value) => {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
};

const clearRoundTimer = (roundId) => {
  const timer = timers.get(roundId.toString());

  if (timer) {
    clearTimeout(timer);
    timers.delete(roundId.toString());
  }
};

const finishRound = async (roundId, roomCode, sessionId) => {
  try {
    clearRoundTimer(roundId);

    const round = await Round.findById(roundId);

    if (!round || round.status !== "active") return;

    round.status = "expired";
    round.remainingTime = 0;
    round.endedAt = new Date();

    await round.save();

    const session = await GameSession.findById(sessionId);

    if (session) {
      session.status = "waiting";
      await session.save();
    }

    broadcastToRoom(roomCode, {
      type: "ROUND_EXPIRED",
      answer: round.answer,
      winner: null,
      message: "Time is up! The round has ended.",
    });
  } catch (error) {
    console.error("Round timer error:", error.message);
  }
};

const startRoundTimer = (round, session) => {
  clearRoundTimer(round._id);

  const duration = round.remainingTime ?? round.duration;

  round.remainingTime = duration;

  const timer = setTimeout(() => {
    finishRound(round._id, session.roomCode, session._id);
  }, duration * 1000);

  timers.set(round._id.toString(), timer);
};

const pauseActiveRound = async (session) => {
  const round = await Round.findOne({
    gameSession: session._id,
    status: "active",
  });

  if (!round) {
    session.status = "paused";
    await session.save();
    return;
  }

  const elapsedSeconds = Math.floor(
    (Date.now() - new Date(round.startedAt).getTime()) / 1000,
  );

  round.remainingTime = Math.max(
    0,
    (round.remainingTime ?? round.duration) - elapsedSeconds,
  );

  clearRoundTimer(round._id);

  round.status = "paused";
  round.pausedAt = new Date();

  session.status = "paused";

  await round.save();
  await session.save();

  broadcastToRoom(session.roomCode, {
    type: "GAME_PAUSED",
    remainingTime: round.remainingTime,
    message: "The game is paused while a new Game Master is selected.",
  });
};

const resumeActiveRound = async (session) => {
  const round = await Round.findOne({
    gameSession: session._id,
    status: "paused",
  });

  if (!round) {
    session.status = "waiting";
    await session.save();

    broadcastToRoom(session.roomCode, {
      type: "GAME_RESUMED",
      message: "A new Game Master has taken over.",
    });

    return;
  }

  round.status = "active";
  round.startedAt = new Date();
  round.pausedAt = null;

  session.status = "active";

  await round.save();
  await session.save();

  startRoundTimer(round, session);

  broadcastToRoom(session.roomCode, {
    type: "GAME_RESUMED",
    question: round.question,
    duration: round.remainingTime,
    startedAt: round.startedAt,
    remainingTime: round.remainingTime,
    message: "The game has resumed.",
  });
};

const assignNextGameMaster = async (session, preferredPlayerId = null) => {
  const eligiblePlayers = session.players.filter(
    (player) =>
      player.connected &&
      player.user.toString() !== session.gameMaster.toString(),
  );

  if (eligiblePlayers.length === 0) return null;

  let nextGameMaster;

  if (preferredPlayerId) {
    nextGameMaster = eligiblePlayers.find(
      (player) => player.user.toString() === preferredPlayerId.toString(),
    );
  }

  if (!nextGameMaster) {
    nextGameMaster =
      eligiblePlayers[Math.floor(Math.random() * eligiblePlayers.length)];
  }

  const previousGameMaster = session.gameMaster;

  const previousMasterExists = session.players.some(
    (player) => player.user.toString() === previousGameMaster.toString(),
  );

  if (!previousMasterExists) {
    session.players.push({
      user: previousGameMaster,
      score: 0,
      connected: true,
    });
  }

  session.gameMaster = nextGameMaster.user;

  await session.save();

  return nextGameMaster.user;
};

const createRound = async (req, res) => {
  try {
    const { roomCode, userId, question, answer, duration } = req.body;

    if (
      typeof roomCode !== "string" ||
      !roomCode.trim() ||
      typeof userId !== "string" ||
      !userId.trim() ||
      typeof question !== "string" ||
      !question.trim() ||
      typeof answer !== "string" ||
      !answer.trim()
    ) {
      return res.status(400).json({
        message: "Room code, user ID, question and answer are required",
      });
    }

    const session = await GameSession.findOne({
      roomCode: roomCode.trim().toUpperCase(),
    });

    if (!session) {
      return res.status(404).json({
        message: "Game session not found",
      });
    }

    if (session.gameMaster.toString() !== userId.trim()) {
      return res.status(403).json({
        message: "Only the game master can create a round",
      });
    }

    if (session.status !== "waiting") {
      return res.status(400).json({
        message: "Game session is not waiting",
      });
    }

    const existingRound = await Round.findOne({
      gameSession: session._id,
      status: { $in: ["waiting", "active", "paused"] },
    });

    if (existingRound) {
      return res.status(400).json({
        message: "A round is already waiting or in progress",
      });
    }

    const roundDuration = duration === undefined ? 60 : Number(duration);

    if (
      !Number.isInteger(roundDuration) ||
      roundDuration < 1 ||
      roundDuration > 3600
    ) {
      return res.status(400).json({
        message: "Duration must be between 1 and 3600 seconds",
      });
    }

    const round = await Round.create({
      gameSession: session._id,
      question: question.trim(),
      answer: answer.trim(),
      duration: roundDuration,
      remainingTime: roundDuration,
    });

    return res.status(201).json({
      message: "Round created successfully",
      round,
    });
  } catch (error) {
    return res.status(500).json({
      message: error.message,
    });
  }
};

const startRound = async (req, res) => {
  try {
    const { roomCode, userId } = req.body;

    if (!roomCode || !userId) {
      return res.status(400).json({
        message: "Room code and user ID are required",
      });
    }

    const session = await GameSession.findOne({
      roomCode: roomCode.toUpperCase(),
    });

    if (!session) {
      return res.status(404).json({
        message: "Game session not found",
      });
    }

    if (session.gameMaster.toString() !== userId) {
      return res.status(403).json({
        message: "Only the game master can start a round",
      });
    }

    if (session.status !== "waiting") {
      return res.status(400).json({
        message: "Game session is not waiting",
      });
    }

    const connectedPlayers = session.players.filter(
      (player) =>
        player.connected &&
        player.user.toString() !== session.gameMaster.toString(),
    );

    if (connectedPlayers.length <= 2) {
      return res.status(400).json({
        message: "More than two connected players are required to start",
      });
    }

    const round = await Round.findOne({
      gameSession: session._id,
      status: "waiting",
    });

    if (!round) {
      return res.status(404).json({
        message: "No waiting round found",
      });
    }

    round.status = "active";
    round.startedAt = new Date();
    round.remainingTime = round.duration;

    session.status = "active";

    await round.save();
    await session.save();

    broadcastToRoom(session.roomCode, {
      type: "ROUND_STARTED",
      question: round.question,
      duration: round.duration,
      startedAt: round.startedAt,
    });

    startRoundTimer(round, session);

    return res.status(200).json({
      message: "Round started successfully",
      round,
    });
  } catch (error) {
    return res.status(500).json({
      message: error.message,
    });
  }
};

const submitGuess = async (req, res) => {
  try {
    const { roomCode, userId, guess } = req.body;

    if (
      typeof roomCode !== "string" ||
      !roomCode.trim() ||
      typeof userId !== "string" ||
      !userId.trim() ||
      typeof guess !== "string" ||
      !guess.trim()
    ) {
      return res.status(400).json({
        message: "Room code, user ID and guess are required",
      });
    }

    const session = await GameSession.findOne({
      roomCode: roomCode.trim().toUpperCase(),
    });

    if (!session) {
      return res.status(404).json({
        message: "Game session not found",
      });
    }

    if (session.status !== "active") {
      return res.status(400).json({
        message: "There is no active round",
      });
    }

    if (session.gameMaster.toString() === userId.trim()) {
      return res.status(403).json({
        message: "The game master cannot submit guesses",
      });
    }

    const player = session.players.find(
      (item) => item.user.toString() === userId.trim() && item.connected,
    );

    if (!player) {
      return res.status(403).json({
        message: "You are not a connected player in this session",
      });
    }

    const round = await Round.findOne({
      gameSession: session._id,
      status: "active",
    });

    if (!round) {
      return res.status(404).json({
        message: "No active round found",
      });
    }

    let playerAttempts = round.attempts.find(
      (item) => item.player.toString() === userId.trim(),
    );

    if (!playerAttempts) {
      round.attempts.push({
        player: userId.trim(),
        guesses: [],
      });

      playerAttempts = round.attempts[round.attempts.length - 1];
    }

    if (playerAttempts.guesses.length >= 3) {
      return res.status(400).json({
        message: "You have used all your attempts",
      });
    }

    const isCorrect = normalizeAnswer(guess) === normalizeAnswer(round.answer);

    playerAttempts.guesses.push({
      value: guess.trim(),
      isCorrect,
    });

    await round.save();

    broadcastToRoom(session.roomCode, {
      type: "GUESS_SUBMITTED",
      userId: userId.trim(),
      guess: guess.trim(),
      isCorrect,
      attemptsUsed: playerAttempts.guesses.length,
      attemptsRemaining: 3 - playerAttempts.guesses.length,
    });

    if (!isCorrect) {
      return res.status(200).json({
        message: "Wrong guess",
        attemptsUsed: playerAttempts.guesses.length,
        attemptsRemaining: 3 - playerAttempts.guesses.length,
      });
    }

    clearRoundTimer(round._id);

    round.status = "won";
    round.winner = userId.trim();
    round.endedAt = new Date();
    round.remainingTime = 0;

    session.status = "waiting";
    player.score += 10;

    await round.save();

    // Get the winner's username for the room-wide announcement.
    const winnerUser = await User.findById(userId.trim()).select("username");
    const winnerUsername = winnerUser?.username || "A player";

    const previousGameMaster = session.gameMaster;
    const nextGameMaster = await assignNextGameMaster(session, userId.trim());

    if (!nextGameMaster) {
      await session.save();
    }

    broadcastToRoom(session.roomCode, {
      type: "SCORES_UPDATED",
      scores: session.players.map((item) => ({
        userId: item.user.toString(),
        score: item.score,
      })),
    });

    broadcastToRoom(session.roomCode, {
      type: "GAME_MASTER_CHANGED",
      previousGameMaster: previousGameMaster.toString(),
      nextGameMaster: nextGameMaster
        ? nextGameMaster.toString()
        : previousGameMaster.toString(),
    });

    // Send the winner's username and correct answer to everyone in the room.
    broadcastToRoom(session.roomCode, {
      type: "ROUND_WON",
      winner: userId.trim(),
      winnerUsername,
      answer: round.answer,
      pointsAwarded: 10,
      nextGameMaster: session.gameMaster,
    });

    return res.status(200).json({
      message: "You have won!",
      winner: userId.trim(),
      winnerUsername,
      answer: round.answer,
      pointsAwarded: 10,
      nextGameMaster: session.gameMaster,
    });
  } catch (error) {
    return res.status(500).json({
      message: error.message,
    });
  }
};

const recoverActiveRoundTimers = async () => {
  try {
    const activeRounds = await Round.find({
      status: "active",
    });

    for (const round of activeRounds) {
      const session = await GameSession.findById(round.gameSession);

      if (!session || session.status !== "active") {
        round.status = "paused";
        round.pausedAt = new Date();
        await round.save();
        continue;
      }

      const elapsedSeconds = Math.floor(
        (Date.now() - new Date(round.startedAt).getTime()) / 1000,
      );

      const remainingTime = Math.max(
        0,
        (round.remainingTime ?? round.duration) - elapsedSeconds,
      );

      if (remainingTime <= 0) {
        await finishRound(round._id, session.roomCode, session._id);
        continue;
      }

      round.remainingTime = remainingTime;
      round.startedAt = new Date();

      await round.save();

      startRoundTimer(round, session);

      console.log(
        `Recovered round ${round._id}: ${remainingTime} seconds remaining`,
      );
    }

    console.log("Round timer recovery completed");
  } catch (error) {
    console.error("Round recovery error:", error.message);
    throw error;
  }
};

module.exports = {
  createRound,
  startRound,
  submitGuess,
  pauseActiveRound,
  resumeActiveRound,
  assignNextGameMaster,
  recoverActiveRoundTimers,
};
