
import { useState, useEffect, useRef } from "react";
import "./App.css";

const API = import.meta.env.DEV
  ? "http://localhost:5000/api/game-sessions"
  : "https://guessmaster-backend-t1ri.onrender.com/api/game-sessions";

const WS_URL = import.meta.env.DEV
  ? "ws://localhost:5000"
  : "wss://guessmaster-backend-t1ri.onrender.com";

function App() {
  const [roomCode, setRoomCode] = useState("");
  const [username, setUsername] = useState("");
  const [usernameAction, setUsernameAction] = useState(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [screen, setScreen] = useState(() =>
    localStorage.getItem("guessmasterSession") ? "restoring" : "home"
  );

  const [currentUser, setCurrentUser] = useState(null);
  const [roomData, setRoomData] = useState(null);
  const [currentRound, setCurrentRound] = useState(null);
  const [isRoundPaused, setIsRoundPaused] = useState(false);
  const [winnerAnnouncement, setWinnerAnnouncement] = useState(null);

  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [duration, setDuration] = useState(60);
  const [guess, setGuess] = useState("");
  const [attemptsRemaining, setAttemptsRemaining] = useState(3);
  const [remainingTime, setRemainingTime] = useState(60);

  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState("");

  const socketRef = useRef(null);
  const chatEndRef = useRef(null);
  const audioContextRef = useRef(null);

  const getAudioContext = () => {
    if (audioContextRef.current) return audioContextRef.current;

    const AudioContextClass =
      window.AudioContext || window.webkitAudioContext;

    if (!AudioContextClass) return null;

    audioContextRef.current = new AudioContextClass();
    return audioContextRef.current;
  };

  const unlockAudio = () => {
    const audioContext = getAudioContext();

    if (audioContext?.state === "suspended") {
      audioContext.resume().catch(() => {});
    }
  };

  const playSound = (soundType) => {
    try {
      const audioContext = getAudioContext();

      if (!audioContext) return;

      if (audioContext.state === "suspended") {
        audioContext.resume().catch(() => {});
      }

      const sounds = {
        join: [
          { frequency: 660, start: 0, duration: 0.12 },
          { frequency: 880, start: 0.13, duration: 0.16 },
        ],
        leave: [
          { frequency: 520, start: 0, duration: 0.14 },
          { frequency: 360, start: 0.15, duration: 0.18 },
        ],
        winner: [
          { frequency: 523, start: 0, duration: 0.18 },
          { frequency: 659, start: 0.19, duration: 0.18 },
          { frequency: 784, start: 0.38, duration: 0.2 },
          { frequency: 1047, start: 0.59, duration: 0.4 },
        ],
      };

      const notes = sounds[soundType];
      if (!notes) return;

      notes.forEach((note) => {
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        const noteStart = audioContext.currentTime + note.start;
        const noteEnd = noteStart + note.duration;

        oscillator.type = "sine";
        oscillator.frequency.setValueAtTime(note.frequency, noteStart);

        gain.gain.setValueAtTime(0.0001, noteStart);
        gain.gain.exponentialRampToValueAtTime(0.16, noteStart + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, noteEnd);

        oscillator.connect(gain);
        gain.connect(audioContext.destination);
        oscillator.start(noteStart);
        oscillator.stop(noteEnd + 0.02);
      });
    } catch (error) {
      console.warn("Could not play room sound:", error.message);
    }
  };

  const fetchRoom = async (code) => {
    const response = await fetch(`${API}/${code}`);
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.message || "Could not load room.");
    }

    setRoomData(data);
    return data;
  };

  const finishLeavingRoom = () => {
    localStorage.removeItem("guessmasterSession");

    socketRef.current = null;

    setScreen("home");
    setCurrentUser(null);
    setRoomData(null);
    setCurrentRound(null);
    setIsRoundPaused(false);
    setWinnerAnnouncement(null);
    setChatMessages([]);
    setChatInput("");
    setUsernameAction(null);
    setMessage("");
    setError("");
  };

  const connectToRoom = (user, code, initialRoomData) => {
    setCurrentUser(user);
    setUsernameAction(null);
    setChatMessages([]);
    setChatInput("");
    setWinnerAnnouncement(null);

    localStorage.setItem(
      "guessmasterSession",
      JSON.stringify({
        userId: user._id,
        username: user.username,
        roomCode: code,
      }),
    );

    if (socketRef.current) {
      socketRef.current.close();
    }

    const socket = new WebSocket(WS_URL);
    socketRef.current = socket;

    socket.onopen = () => {
      socket.send(
        JSON.stringify({
          type: "JOIN_ROOM",
          roomCode: code,
          userId: user._id,
          isNewPlayer: initialRoomData?.reconnected === false,
        }),
      );
    };

    socket.onmessage = async (event) => {
      const data = JSON.parse(event.data);

      if (data.type === "LEAVE_ROOM_CONFIRMED") {
        finishLeavingRoom();
        return;
      }

      if (data.type === "ROOM_JOINED") {
        if (initialRoomData?.gameSession) {
          setRoomData(initialRoomData);
          setIsRoundPaused(initialRoomData.gameSession.status === "paused");
          setScreen("room");
          setMessage("Connected to game room!");
          setError("");
        } else {
          setError("Room information is missing. Please reconnect.");
        }
      }

      if (data.type === "ERROR") {
        setError(data.message);
      }

      if (data.type === "ROOM_MESSAGE") {
        setChatMessages((previousMessages) => [
          ...previousMessages,
          {
            id: `${Date.now()}-${Math.random()}`,
            userId: data.userId,
            message: data.message,
          },
        ]);
      }

      if (data.type === "PLAYER_JOINED") {
        playSound("join");
        setMessage(data.message || "A player has joined the room.");
      }

      if (data.type === "PLAYER_LEFT") {
        playSound("leave");
        setMessage(data.message || "A player has left the room.");
      }

      if (
        data.type === "PLAYER_JOINED" ||
        data.type === "PLAYER_LEFT" ||
        data.type === "PLAYER_RECONNECTED" ||
        data.type === "PLAYER_DISCONNECTED" ||
        data.type === "SCORES_UPDATED" ||
        data.type === "GAME_MASTER_CHANGED"
      ) {
        try {
          await fetchRoom(code);

          if (data.type === "GAME_MASTER_CHANGED") {
            setMessage("The Game Master has changed.");
          }
        } catch (err) {
          setError(err.message);
        }
      }

      if (data.type === "GAME_PAUSED") {
        setIsRoundPaused(true);

        if (typeof data.remainingTime === "number") {
          setRemainingTime(data.remainingTime);
        }

        setMessage(data.message || "The game is paused.");
        await fetchRoom(code);
      }

      if (data.type === "GAME_RESUMED") {
        setIsRoundPaused(false);

        if (data.question) {
          setCurrentRound({
            type: "ROUND_STARTED",
            status: "active",
            question: data.question,
            duration: data.duration,
            startedAt: data.startedAt,
          });

          setRemainingTime(data.remainingTime ?? data.duration);
        }

        setMessage(data.message || "The game has resumed.");
        await fetchRoom(code);
      }

      if (data.type === "ROUND_STARTED") {
        setWinnerAnnouncement(null);

        setCurrentRound({
          ...data,
          status: "active",
        });

        setIsRoundPaused(false);
        setAttemptsRemaining(3);
        setGuess("");
        setRemainingTime(data.duration);

        setRoomData((previousRoom) => {
          if (!previousRoom) return previousRoom;

          return {
            ...previousRoom,
            gameSession: {
              ...previousRoom.gameSession,
              status: "active",
            },
          };
        });

        setMessage("The round has started!");
      }

      if (data.type === "GUESS_SUBMITTED") {
        if (data.userId === user._id) {
          setAttemptsRemaining(data.attemptsRemaining);
          setMessage(data.isCorrect ? "Correct guess!" : "Wrong guess!");
        }
      }

      if (data.type === "ROUND_WON") {
        playSound("winner");

        const isWinner = String(data.winner) === String(user._id);

        setWinnerAnnouncement({
          winnerUsername: data.winnerUsername || "A player",
          answer: data.answer,
          isWinner,
          pointsAwarded: data.pointsAwarded || 10,
        });

        setMessage("");
        setError("");
        setCurrentRound(null);
        setIsRoundPaused(false);
        setAttemptsRemaining(3);

        await fetchRoom(code);
      }

      if (data.type === "ROUND_EXPIRED") {
        setWinnerAnnouncement(null);
        setMessage("Time is up! The answer was: " + data.answer);
        setCurrentRound(null);
        setIsRoundPaused(false);
        await fetchRoom(code);
      }

      if (data.type === "SESSION_DELETED") {
        localStorage.removeItem("guessmasterSession");

        setError(data.message);
        setScreen("home");
        setRoomData(null);
        setCurrentUser(null);
        setCurrentRound(null);
        setIsRoundPaused(false);
        setWinnerAnnouncement(null);
        setChatMessages([]);
        setUsernameAction(null);
      }
    };

    socket.onerror = () => {
      setError("WebSocket connection error.");
    };

    socket.onclose = () => {
      console.log("Disconnected from game room");
    };
  };

  const sendChatMessage = (event) => {
    event.preventDefault();

    const cleanedMessage = chatInput.trim();

    if (!cleanedMessage) return;

    const socket = socketRef.current;

    if (!socket || socket.readyState !== WebSocket.OPEN) {
      setError("Chat is not connected. Please reconnect to the room.");
      return;
    }

    socket.send(
      JSON.stringify({
        type: "ROOM_MESSAGE",
        message: cleanedMessage,
      }),
    );

    setChatInput("");
    setError("");
  };

  const createGame = async () => {
    unlockAudio();
    const cleanedUsername = username.trim();

    if (!cleanedUsername) {
      setError("Enter your username first.");
      return;
    }

    setLoading(true);
    setError("");
    setMessage("");

    try {
      const response = await fetch(`${API}/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: cleanedUsername }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message);
      }

      connectToRoom(data.user, data.gameSession.roomCode, data);
    } catch (err) {
      setError(err.message || "Could not create room.");
    } finally {
      setLoading(false);
    }
  };

  const joinGame = async () => {
    unlockAudio();
    const cleanedUsername = username.trim();

    if (!cleanedUsername) {
      setError("Enter your username first.");
      return;
    }

    if (!roomCode.trim()) {
      setError("Enter a room code first.");
      return;
    }

    setLoading(true);
    setError("");
    setMessage("");

    try {
      const response = await fetch(`${API}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: cleanedUsername,
          roomCode: roomCode.trim().toUpperCase(),
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message);
      }

      connectToRoom(data.user, data.gameSession.roomCode, data);
    } catch (err) {
      setError(err.message || "Could not join room.");
    } finally {
      setLoading(false);
    }
  };

  const createRound = async () => {
    setLoading(true);
    setError("");
    setMessage("");

    try {
      const response = await fetch(`${API}/rounds/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomCode: roomData.gameSession.roomCode,
          userId: currentUser._id,
          question,
          answer,
          duration: Number(duration),
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message);
      }

      setCurrentRound(data.round);
      setMessage("Question created. You can now start the round.");
      setQuestion("");
      setAnswer("");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const startRound = async () => {
    setLoading(true);
    setError("");

    try {
      const response = await fetch(`${API}/rounds/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomCode: roomData.gameSession.roomCode,
          userId: currentUser._id,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message);
      }

      setMessage("Round started!");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const submitGuess = async () => {
    if (!guess.trim()) {
      setError("Enter your guess first.");
      return;
    }

    setLoading(true);
    setError("");

    try {
      const response = await fetch(`${API}/rounds/guess`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomCode: roomData.gameSession.roomCode,
          userId: currentUser._id,
          guess,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message);
      }

      setGuess("");
      setAttemptsRemaining(data.attemptsRemaining ?? 3);
      setMessage(data.message);
      await fetchRoom(roomData.gameSession.roomCode);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const copyRoomCode = async () => {
    try {
      await navigator.clipboard.writeText(roomData.gameSession.roomCode);
      setMessage("Room code copied!");
    } catch {
      setMessage("Room code: " + roomData.gameSession.roomCode);
    }
  };

  const leaveRoom = () => {
    const socket = socketRef.current;

    if (socket && socket.readyState === WebSocket.OPEN) {
      setMessage("Leaving room...");

      socket.send(
        JSON.stringify({
          type: "LEAVE_ROOM",
        })
      );

      return;
    }

    finishLeavingRoom();

    if (socket && socket.readyState !== WebSocket.CLOSED) {
      socket.close();
    }
  };

  useEffect(() => {
    const savedSession = localStorage.getItem("guessmasterSession");

    if (!savedSession) return;

    let cancelled = false;

    const reconnectPlayer = async () => {
      try {
        const saved = JSON.parse(savedSession);

        if (!saved.userId || !saved.roomCode) {
          throw new Error("Saved session is invalid.");
        }

        const response = await fetch(`${API}/join`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            userId: saved.userId,
            roomCode: saved.roomCode,
          }),
        });

        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.message || "Could not reconnect.");
        }

        if (cancelled) return;

        setRoomCode(saved.roomCode);
        setUsername(saved.username || data.user.username || "");
        connectToRoom(data.user, saved.roomCode, data);
      } catch (err) {
        if (!cancelled) {
          setError(err.message);
          setScreen("home");
        }
      }
    };

    reconnectPlayer();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMessages]);

  useEffect(() => {
    if (!currentRound?.startedAt || !currentRound?.duration || isRoundPaused) {
      return;
    }

    const updateTimer = () => {
      const start = new Date(currentRound.startedAt).getTime();
      const end = start + currentRound.duration * 1000;
      const seconds = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setRemainingTime(seconds);
    };

    updateTimer();
    const interval = setInterval(updateTimer, 1000);

    return () => clearInterval(interval);
  }, [currentRound, isRoundPaused]);

  useEffect(() => {
    return () => {
      socketRef.current?.close();
    };
  }, []);

  const isGameMaster =
    roomData &&
    currentUser &&
    String(roomData.gameSession.gameMaster._id) === String(currentUser._id);

  if (screen === "room" && roomData && currentUser) {
    const session = roomData.gameSession;
    const players = session.players || [];

    return (
      <main className="game-room-page">
        <div className="room-header">
          <div className="room-brand">GuessMaster!</div>
          <button className="room-leave-button" onClick={leaveRoom}>
            LEAVE ROOM
          </button>
        </div>

        <section className="room-main">
          <div className="room-code-panel">
            <span>ROOM CODE</span>
            <h1>{session.roomCode}</h1>
            <button onClick={copyRoomCode}>COPY CODE</button>
          </div>

          <div className="room-status">
            <span className="connection-dot"></span>
            {session.status === "active"
              ? "ROUND IN PROGRESS"
              : session.status === "paused"
                ? "GAME PAUSED"
                : "WAITING FOR PLAYERS"}
          </div>

          <section className="room-players-panel">
            <h2>PLAYERS IN THIS ROOM</h2>

            <div className="room-player game-master-player">
              <div>
                <strong>{session.gameMaster.username}</strong>
                <small>GAME MASTER</small>
              </div>
              <span className="player-role">HOST</span>
            </div>

            {players
              .filter(
                (player) =>
                  String(player.user._id) !== String(session.gameMaster._id),
              )
              .map((player) => (
                <div className="room-player" key={player.user._id}>
                  <div>
                    <strong>{player.user.username}</strong>
                    <small>
                      {player.connected ? "CONNECTED" : "DISCONNECTED"}
                    </small>
                  </div>
                  <span className="player-score">{player.score} PTS</span>
                </div>
              ))}

            <p className="room-player-count">
              {roomData.connectedPlayers} connected player(s), excluding the
              Game Master
            </p>
          </section>

          <section className="room-game-panel">
            {session.status === "paused" && (
              <>
                <h2>GAME PAUSED</h2>
                <p>The game is waiting for an available Game Master.</p>

                {currentRound?.question && (
                  <>
                    <h3>{currentRound.question}</h3>
                    <div className="round-timer">
                      {remainingTime}s remaining
                    </div>
                  </>
                )}
              </>
            )}

            {session.status !== "paused" &&
              currentRound?.status === "waiting" &&
              isGameMaster && (
                <>
                  <h2>YOUR QUESTION IS READY</h2>
                  <p>Share the room with your players, then start the round.</p>
                  <button
                    className="room-primary-button"
                    onClick={startRound}
                    disabled={loading}
                  >
                    {loading ? "PLEASE WAIT..." : "START ROUND"}
                  </button>
                </>
              )}

            {!currentRound && isGameMaster && session.status === "waiting" && (
              <>
                <h2>CREATE A QUESTION</h2>
                <p>Enter a question and its correct answer.</p>

                <input
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="Enter your question"
                />

                <input
                  value={answer}
                  onChange={(e) => setAnswer(e.target.value)}
                  placeholder="Enter the correct answer"
                />

                <label className="duration-label">
                  ROUND DURATION (SECONDS)
                </label>

                <input
                  type="number"
                  min="1"
                  max="3600"
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                />

                <button
                  className="room-primary-button"
                  onClick={createRound}
                  disabled={loading || !question.trim() || !answer.trim()}
                >
                  {loading ? "PLEASE WAIT..." : "CREATE QUESTION"}
                </button>
              </>
            )}

            {!isGameMaster && !currentRound && session.status === "waiting" && (
              <>
                <h2>WAITING FOR THE GAME MASTER</h2>
                <p>The Game Master will create and start the next question.</p>
              </>
            )}

            {currentRound?.type === "ROUND_STARTED" &&
              session.status === "active" && (
                <>
                  <div className="round-timer">{remainingTime}s</div>
                  <h2>{currentRound.question}</h2>

                  {!isGameMaster && (
                    <>
                      <p>Attempts remaining: {attemptsRemaining}</p>
                      <input
                        value={guess}
                        onChange={(e) => setGuess(e.target.value)}
                        placeholder="Enter your answer"
                        disabled={
                          attemptsRemaining === 0 || remainingTime === 0
                        }
                      />
                      <button
                        className="room-primary-button"
                        onClick={submitGuess}
                        disabled={
                          loading ||
                          !guess.trim() ||
                          attemptsRemaining === 0 ||
                          remainingTime === 0
                        }
                      >
                        SUBMIT GUESS
                      </button>
                    </>
                  )}

                  {isGameMaster && (
                    <p>Players are now submitting their guesses.</p>
                  )}
                </>
              )}

            {currentRound &&
              currentRound.status === "waiting" &&
              !isGameMaster &&
              session.status === "waiting" && (
                <p>Get ready! The Game Master is preparing the round.</p>
              )}
          </section>

          <section className="room-chat-panel">
            <div className="room-chat-heading">
              <div>
                <h2>ROOM CHAT</h2>
                <p>Chat with everyone in this room.</p>
              </div>
            </div>

            <div className="chat-messages" aria-live="polite">
              {chatMessages.length === 0 ? (
                <p className="chat-empty">
                  No messages yet. Start the conversation!
                </p>
              ) : (
                chatMessages.map((chat) => {
                  const isOwnMessage =
                    String(chat.userId) === String(currentUser._id);

                  const sender =
                    String(session.gameMaster._id) === String(chat.userId)
                      ? session.gameMaster.username
                      : players.find(
                          (player) =>
                            String(player.user._id) === String(chat.userId),
                        )?.user.username || "Unknown player";

                  return (
                    <div
                      key={chat.id}
                      className={`chat-message ${
                        isOwnMessage ? "own-message" : ""
                      }`}
                    >
                      <div className="chat-message-header">
                        <strong>{isOwnMessage ? "You" : sender}</strong>
                      </div>
                      <p className="chat-message-text">{chat.message}</p>
                    </div>
                  );
                })
              )}

              <div ref={chatEndRef} />
            </div>

            <form className="chat-form" onSubmit={sendChatMessage}>
              <input
                className="chat-input"
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Type a message..."
                maxLength={500}
                aria-label="Chat message"
              />

              <button
                className="chat-send-button"
                type="submit"
                disabled={!chatInput.trim()}
              >
                SEND
              </button>
            </form>
          </section>

          {message && <div className="room-message success">{message}</div>}
          {error && <div className="room-message error">{error}</div>}
        </section>

        {winnerAnnouncement && (
          <div className="winner-modal-overlay">
            <section
              className="winner-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="winner-modal-title"
            >
              <div className="winner-modal-glow"></div>

              <div className="winner-modal-content">
                <div className="winner-trophy">🏆</div>

                {winnerAnnouncement.isWinner ? (
                  <>
                    <span className="winner-modal-label">
                      ROUND COMPLETED
                    </span>

                    <h2 id="winner-modal-title">YOU WON!</h2>

                    <h3 className="winner-modal-name">
                      Congratulations, {winnerAnnouncement.winnerUsername}!
                    </h3>

                    <p className="winner-modal-description">
                      You guessed the correct answer!
                    </p>

                    <div className="winner-modal-points">
                      +{winnerAnnouncement.pointsAwarded} POINTS!
                    </div>

                    <div className="winner-modal-answer">
                      <span>CORRECT ANSWER</span>
                      <strong>{winnerAnnouncement.answer}</strong>
                    </div>

                    <p className="winner-modal-description">
                      You are the next Game Master. Get ready for your next
                      round!
                    </p>
                  </>
                ) : (
                  <>
                    <span className="winner-modal-label">
                      ROUND COMPLETED
                    </span>

                    <h2 id="winner-modal-title">WE HAVE A WINNER!</h2>

                    <h3 className="winner-modal-name">
                      {winnerAnnouncement.winnerUsername} won this round!
                    </h3>

                    <p className="winner-modal-description">
                      Congratulations to the winner!
                    </p>

                    <div className="winner-modal-answer">
                      <span>CORRECT ANSWER</span>
                      <strong>{winnerAnnouncement.answer}</strong>
                    </div>

                    <p className="winner-modal-description">
                      Better luck next round. Keep playing!
                    </p>
                  </>
                )}

                <button
                  className="winner-continue-button"
                  onClick={() => setWinnerAnnouncement(null)}
                >
                  CONTINUE
                </button>
              </div>
            </section>
          </div>
        )}
      </main>
    );
  }

  if (screen === "restoring") {
    return (
      <main className="guessme-page">
        <section className="home-center">
          <p>RESTORING YOUR GAME...</p>
        </section>
      </main>
    );
  }

  return (
    <main className="guessme-page">
      <div className="ambient-light">
        <span className="light-cloud cloud-one"></span>
        <span className="light-cloud cloud-two"></span>
        <span className="light-cloud cloud-three"></span>
      </div>

      <div className="particles">
        {Array.from({ length: 130 }, (_, i) => (
          <span
            key={i}
            className="particle"
            style={{
              left: `${(i * 47 + 13) % 100}%`,
              top: `${(i * 61 + 9) % 100}%`,
              animationDelay: `${-(i % 15)}s`,
              animationDuration: `${7 + (i % 12)}s`,
              "--particle-size": `${2 + (i % 6)}px`,
              "--particle-color": `hsl(${(i * 47) % 360}, 100%, 72%)`,
              "--drift-x": `${(i % 2 === 0 ? 1 : -1) * (15 + (i % 45))}px`,
              "--drift-y": `${-20 - (i % 60)}px`,
            }}
          />
        ))}
      </div>

      <div className="top-links">
        <span className="top-link discord">● COMMUNITY</span>
        <span className="top-link">GUESSMASTER</span>
      </div>

      <section className="home-center">
        <header className="game-logo">
          <h1>
            <span>Guess</span>
            <span>Master!</span>
          </h1>
          <div className="tagline">
            <span>Ask</span>
            <span>Questions</span>
            <span>Win!</span>
          </div>
        </header>

        <section className="play-panel">
          <p className="panel-intro">
            Create a game and challenge your friends to guess the correct
            answers!
          </p>

          {!usernameAction ? (
            <>
              <button
                className="create-button"
                onClick={() => {
                  setUsernameAction("create");
                  setError("");
                  setMessage("");
                }}
              >
                CREATE GAME
              </button>

              <div className="join-row">
                <input
                  type="text"
                  placeholder="C O D E . . ."
                  maxLength={6}
                  value={roomCode}
                  onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
                />

                <button
                  className="join-button"
                  onClick={() => {
                    setUsernameAction("join");
                    setError("");
                    setMessage("");
                  }}
                >
                  JOIN GAME
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="join-row">
                <input
                  type="text"
                  placeholder="ENTER YOUR USERNAME"
                  maxLength={20}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  aria-label="Your username"
                  autoFocus
                />
              </div>

              <button
                className="create-button"
                onClick={usernameAction === "create" ? createGame : joinGame}
                disabled={
                  loading ||
                  !username.trim() ||
                  (usernameAction === "join" && !roomCode.trim())
                }
              >
                {loading
                  ? "PLEASE WAIT..."
                  : usernameAction === "create"
                    ? "CONTINUE TO CREATE GAME"
                    : "CONTINUE TO JOIN GAME"}
              </button>

              <button
                type="button"
                className="join-button"
                onClick={() => {
                  setUsernameAction(null);
                  setError("");
                }}
                disabled={loading}
              >
                BACK
              </button>
            </>
          )}

          <div className="panel-divider"></div>

          <p className="public-description">
            Gather your friends and see who can guess the answer first!
          </p>

          <div className="public-row">
            <span className="public-label">3 ATTEMPTS</span>
            <span className="public-play">10 POINTS</span>
          </div>

          <p className="public-caption">
            One question. One winner. Endless fun!
          </p>
        </section>

        {message && <div className="home-message success">{message}</div>}
        {error && <div className="home-message error">{error}</div>}
      </section>

      <section className="discover-section">
        <p className="discover-heading">GET READY TO TEST YOUR KNOWLEDGE!</p>

        <div className="discover-cards">
          <article className="discover-card card-purple">
            <h2>How to play?</h2>
            <p>
              Join a room, listen to the question and be the first player to
              guess the correct answer.
            </p>
            <span className="card-decoration">?</span>
          </article>

          <article className="discover-card card-yellow">
            <h2>Challenge your friends</h2>
            <p>
              Invite players into your room and compete to become the champion.
            </p>
            <span className="card-decoration">✦</span>
          </article>

          <article className="discover-card card-pink">
            <h2>Become the winner!</h2>
            <p>
              Get 10 points when you guess correctly and climb the leaderboard.
            </p>
            <span className="card-decoration">🏆</span>
          </article>
        </div>
      </section>

      <footer className="home-footer">
        GUESSMASTER! · THINK · GUESS · WIN
      </footer>
    </main>
  );
}

export default App;
