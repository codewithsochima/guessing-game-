
const WebSocket = require("ws");

const ws = new WebSocket("ws://localhost:5000");

ws.on("open", () => {
    console.log("WebSocket connected");

    ws.send(JSON.stringify({
        type: "JOIN_ROOM",
        roomCode: "6SBAIU",
        userId: "6b1b0f727046a9fca4bf9bf4"
    }));
});

ws.on("message", (data) => {
    const response = JSON.parse(data.toString());

    console.log("Server response:", response);

    if (response.type === "ROOM_JOINED") {
        console.log("Sending room message...");

        ws.send(JSON.stringify({
            type: "ROOM_MESSAGE",
            message: "Hello everyone! PlayerTwo is here."
        }));
    }
});

ws.on("error", (error) => {
    console.log("WebSocket error:", error.message);
});
