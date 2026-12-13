import { WebSocketServer } from 'ws';
import http from 'http';

const PORT = process.env.PORT || 8080;

// Create a basic HTTP server (required for cloud health checks like Render/Fly.io)
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('AirBridge Signaling Server Online');
});

const wss = new WebSocketServer({ server });

// Map<roomCode, Set<WebSocket>> — stores active 2-device rooms in memory
const rooms = new Map();

// Helper: Generate a random 6-digit room PIN
function generateRoomCode() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

wss.on('connection', (ws) => {
  let currentRoom = null;

  // Heartbeat to prevent cloud load balancers from dropping idle connections
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (rawData) => {
    let msg;
    try {
      // Guard against oversized signaling payloads (max 64KB for SDP/ICE)
      if (rawData.length > 65536) return;
      msg = JSON.parse(rawData.toString());
    } catch {
      return;
    }

    // 1. Host creates a new pairing room
    if (msg.type === 'create-room') {
      let code = generateRoomCode();
      while (rooms.has(code)) code = generateRoomCode();

      currentRoom = code;
      rooms.set(code, new Set([ws]));
      ws.send(JSON.stringify({ type: 'room-created', room: code }));
      return;
    }

    // 2. Peer joins an existing room via QR scan or 6-digit PIN
    if (msg.type === 'join-room' && typeof msg.room === 'string') {
      const roomPeers = rooms.get(msg.room);
      if (!roomPeers) {
        ws.send(JSON.stringify({ type: 'error', message: 'Room not found or expired.' }));
        return;
      }
      if (roomPeers.size >= 2) {
        ws.send(JSON.stringify({ type: 'error', message: 'Room is already full (max 2 devices).' }));
        return;
      }

      currentRoom = msg.room;
      roomPeers.add(ws);

      // Notify both devices that pairing can begin
      roomPeers.forEach((peer) => {
        peer.send(JSON.stringify({
          type: 'peer-joined',
          initiator: peer !== ws // The room creator initiates the WebRTC Offer
        }));
      });
      return;
    }

    // 3. Relay WebRTC SDP Offer, SDP Answer, and ICE Candidates to the other peer
    if (['offer', 'answer', 'ice-candidate'].includes(msg.type) && currentRoom) {
      const roomPeers = rooms.get(currentRoom);
      if (!roomPeers) return;

      roomPeers.forEach((peer) => {
        if (peer !== ws && peer.readyState === 1) {
          peer.send(JSON.stringify(msg));
        }
      });
    }
  });

  // Cleanup when either device closes the tab
  ws.on('close', () => {
    if (currentRoom && rooms.has(currentRoom)) {
      const roomPeers = rooms.get(currentRoom);
      roomPeers.delete(ws);
      roomPeers.forEach((peer) => {
        if (peer.readyState === 1) {
          peer.send(JSON.stringify({ type: 'peer-disconnected' }));
        }
      });
      if (roomPeers.size === 0) rooms.delete(currentRoom);
    }
  });
});

// Ping clients every 25 seconds to keep WebSockets alive
setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 25000);

server.listen(PORT, () => {
  console.log(`Signaling server listening on port ${PORT}`);
});
