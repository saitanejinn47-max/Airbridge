const CHUNK_SIZE = 64 * 1024; // 64 KB per chunk (safe across Safari & Chrome WebRTC)
const MAX_BUFFER_AMOUNT = 4 * 1024 * 1024; // Pause sending if buffer exceeds 4 MB

export interface FileMeta {
  id: string;
  name: string;
  size: number;
  mimeType: string;
}

export interface SharedTextItem {
  id: string;
  text: string;
  sender: 'me' | 'peer';
  timestamp: number;
}

export class P2PBridge {
  private pc: RTCPeerConnection;
  private dc: RTCDataChannel | null = null;
  private ws: WebSocket;

  // Incoming file reconstruction state
  private incomingMeta: FileMeta | null = null;
  private incomingBuffers: ArrayBuffer[] = [];
  private receivedBytes = 0;

  // UI Event Callbacks
  public onRoomCreated?: (roomCode: string) => void;
  public onConnectionStateChange?: (state: 'waiting' | 'connecting' | 'connected' | 'disconnected') => void;
  public onTextReceived?: (text: string) => void;
  public onTransferProgress?: (fileName: string, progress: number, direction: 'send' | 'receive') => void;
  public onFileReceived?: (fileName: string, blobUrl: string) => void;
  public onError?: (msg: string) => void;

  constructor(signalingUrl: string) {
    this.ws = new WebSocket(signalingUrl);

    // Public Google STUN servers discover local/NAT IP pairs;
    // Once paired on the same Wi-Fi, traffic flows directly over LAN!
    this.pc = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    });

    this.setupSignaling();
    this.setupPeerConnection();
  }

  private setupSignaling() {
    this.ws.onopen = () => {
      // Check if opened via QR scan (?room=123456)
      const params = new URLSearchParams(window.location.search);
      const roomParam = params.get('room');
      if (roomParam) {
        this.joinRoom(roomParam);
      } else {
        this.ws.send(JSON.stringify({ type: 'create-room' }));
      }
    };

    this.ws.onmessage = async (event) => {
      const msg = JSON.parse(event.data);

      switch (msg.type) {
        case 'room-created':
          this.onRoomCreated?.(msg.room);
          break;

        case 'peer-joined':
          this.onConnectionStateChange?.('connecting');
          if (msg.initiator) {
            // Creator opens the DataChannel and sends the WebRTC Offer
            this.dc = this.pc.createDataChannel('airbridge', { ordered: true });
            this.setupDataChannel(this.dc);

            const offer = await this.pc.createOffer();
            await this.pc.setLocalDescription(offer);
            this.ws.send(JSON.stringify({ type: 'offer', sdp: offer }));
          }
          break;

        case 'offer':
          await this.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          const answer = await this.pc.createAnswer();
          await this.pc.setLocalDescription(answer);
          this.ws.send(JSON.stringify({ type: 'answer', sdp: answer }));
          break;

        case 'answer':
          await this.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
          break;

        case 'ice-candidate':
          if (msg.candidate) {
            await this.pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
          }
          break;

        case 'peer-disconnected':
          this.onConnectionStateChange?.('disconnected');
          break;

        case 'error':
          this.onError?.(msg.message);
          break;
      }
    };
  }

  private setupPeerConnection() {
    this.pc.onicecandidate = (event) => {
      if (event.candidate && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'ice-candidate', candidate: event.candidate }));
      }
    };

    // Receiver listens for the initiator's DataChannel
    this.pc.ondatachannel = (event) => {
      this.dc = event.channel;
      this.setupDataChannel(this.dc);
    };
  }

  private setupDataChannel(channel: RTCDataChannel) {
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = 512 * 1024; // 512 KB

    channel.onopen = () => {
      this.onConnectionStateChange?.('connected');
    };

    channel.onclose = () => {
      this.onConnectionStateChange?.('disconnected');
    };

    channel.onmessage = (event) => {
      // String messages = JSON control packets or clipboard text
      if (typeof event.data === 'string') {
        const packet = JSON.parse(event.data);

        if (packet.kind === 'clipboard') {
          this.onTextReceived?.(packet.text);
        } else if (packet.kind === 'file-start') {
          this.incomingMeta = packet.meta;
          this.incomingBuffers = [];
          this.receivedBytes = 0;
        } else if (packet.kind === 'file-end' && this.incomingMeta) {
          const blob = new Blob(this.incomingBuffers, { type: this.incomingMeta.mimeType });
          const url = URL.createObjectURL(blob);
          this.onFileReceived?.(this.incomingMeta.name, url);
          this.incomingMeta = null;
          this.incomingBuffers = [];
        }
        return;
      }

      // Binary messages = File chunks (ArrayBuffer)
      if (event.data instanceof ArrayBuffer && this.incomingMeta) {
        this.incomingBuffers.push(event.data);
        this.receivedBytes += event.data.byteLength;
        const pct = Math.min(100, Math.round((this.receivedBytes / this.incomingMeta.size) * 100));
        this.onTransferProgress?.(this.incomingMeta.name, pct, 'receive');
      }
    };
  }

  public joinRoom(roomCode: string) {
    if (this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'join-room', room: roomCode.trim() }));
    }
  }

  // Send text or link to the other device's clipboard feed
  public sendText(text: string) {
    if (!this.dc || this.dc.readyState !== 'open') return;
    this.dc.send(JSON.stringify({ kind: 'clipboard', text }));
  }

  // Stream a file in 64 KB chunks with flow control
  public async sendFile(file: File) {
    if (!this.dc || this.dc.readyState !== 'open') return;

    const meta: FileMeta = {
      id: crypto.randomUUID(),
      name: file.name,
      size: file.size,
      mimeType: file.type || 'application/octet-stream'
    };

    // 1. Announce file metadata
    this.dc.send(JSON.stringify({ kind: 'file-start', meta }));

    // 2. Slice and stream chunks
    let offset = 0;
    while (offset < file.size) {
      // Backpressure pause: wait if WebRTC send buffer is full
      if (this.dc.bufferedAmount > MAX_BUFFER_AMOUNT) {
        await new Promise<void>((resolve) => {
          if (!this.dc) return resolve();
          this.dc.onbufferedamountlow = () => {
            if (this.dc) this.dc.onbufferedamountlow = null;
            resolve();
          };
        });
      }

      const slice = file.slice(offset, offset + CHUNK_SIZE);
      const buffer = await slice.arrayBuffer();
      this.dc.send(buffer);

      offset += buffer.byteLength;
      const pct = Math.min(100, Math.round((offset / file.size) * 100));
      this.onTransferProgress?.(file.name, pct, 'send');
    }

    // 3. Signal completion
    this.dc.send(JSON.stringify({ kind: 'file-end', id: meta.id }));
  }
}
