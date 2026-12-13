import React, { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  Send, Copy, Check, Upload, Download, Smartphone,
  Laptop, ClipboardPaste, Wifi, RefreshCw
} from 'lucide-react';
import { P2PBridge, SharedTextItem } from './core/webrtc';

// Set VITE_SIGNALING_URL in .env (e.g., wss://airbridge-signal.onrender.com)
const SIGNALING_URL = import.meta.env.VITE_SIGNALING_URL || 'ws://localhost:8080';

export default function App() {
  const bridgeRef = useRef<P2PBridge | null>(null);

  const [roomCode, setRoomCode] = useState<string>('');
  const [joinInput, setJoinInput] = useState<string>('');
  const [status, setStatus] = useState<'waiting' | 'connecting' | 'connected' | 'disconnected'>('waiting');
  const [errorMsg, setErrorMsg] = useState<string>('');

  // Clipboard & Link sharing state
  const [draftText, setDraftText] = useState<string>('');
  const [messages, setMessages] = useState<SharedTextItem[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // File transfer state
  const [activeTransfer, setActiveTransfer] = useState<{ name: string; pct: number; dir: 'send' | 'receive' } | null>(null);
  const [receivedFiles, setReceivedFiles] = useState<{ name: string; url: string }[]>([]);

  useEffect(() => {
    const bridge = new P2PBridge(SIGNALING_URL);
    bridgeRef.current = bridge;

    bridge.onRoomCreated = (code) => setRoomCode(code);
    bridge.onConnectionStateChange = (state) => {
      setStatus(state);
      setErrorMsg('');
    };
    bridge.onError = (err) => setErrorMsg(err);

    bridge.onTextReceived = (text) => {
      setMessages((prev) => [
        { id: crypto.randomUUID(), text, sender: 'peer', timestamp: Date.now() },
        ...prev
      ]);
    };

    bridge.onTransferProgress = (name, pct, dir) => {
      setActiveTransfer(pct < 100 ? { name, pct, dir } : null);
    };

    bridge.onFileReceived = (name, url) => {
      setReceivedFiles((prev) => [{ name, url }, ...prev]);
    };
  }, []);

  // Send text/link to peer
  const handleSendText = () => {
    if (!draftText.trim() || !bridgeRef.current) return;
    bridgeRef.current.sendText(draftText.trim());
    setMessages((prev) => [
      { id: crypto.randomUUID(), text: draftText.trim(), sender: 'me', timestamp: Date.now() },
      ...prev
    ]);
    setDraftText('');
  };

  // One-tap Paste from OS Clipboard & Send immediately
  const handlePasteAndSend = async () => {
    try {
      const clipText = await navigator.clipboard.readText();
      if (clipText.trim() && bridgeRef.current) {
        bridgeRef.current.sendText(clipText.trim());
        setMessages((prev) => [
          { id: crypto.randomUUID(), text: clipText.trim(), sender: 'me', timestamp: Date.now() },
          ...prev
        ]);
      }
    } catch {
      setErrorMsg('Tap the text box and paste manually (browser clipboard permission blocked).');
    }
  };

  // Copy received text/link to local clipboard
  const handleCopy = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  // Handle multiple file selection or drag-and-drop
  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || !bridgeRef.current) return;
    for (let i = 0; i < fileList.length; i++) {
      await bridgeRef.current.sendFile(fileList[i]);
    }
  };

  const pairingUrl = `${window.location.origin}/?room=${roomCode}`;
  const isUrl = (str: string) => /^https?:\/\//i.test(str.trim());

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 p-4 md:p-8 flex flex-col items-center">
      {/* Header */}
      <header className="w-full max-w-2xl flex items-center justify-between mb-6 pb-4 border-b border-slate-800">
        <div className="flex items-center gap-2.5">
          <div className="p-2 bg-indigo-600 rounded-xl">
            <Wifi className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="font-bold text-lg tracking-tight">AirBridge P2P</h1>
            <p className="text-xs text-slate-400">iPhone ↔ Chromebook Direct Tunnel</p>
          </div>
        </div>

        <span className={`px-3 py-1 rounded-full text-xs font-medium ${
          status === 'connected' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' :
          status === 'connecting' ? 'bg-amber-500/20 text-amber-400' :
          'bg-slate-800 text-slate-400'
        }`}>
          {status === 'connected' ? '● Direct Wi-Fi Linked' :
           status === 'connecting' ? '◌ Handshaking...' : '○ Waiting for Device'}
        </span>
      </header>

      {errorMsg && (
        <div className="w-full max-w-2xl mb-4 p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-sm">
          {errorMsg}
        </div>
      )}

      {/* PAIRING SCREEN (Shown until both devices connect) */}
      {status !== 'connected' ? (
        <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl p-6 text-center shadow-xl">
          <div className="flex justify-center gap-3 text-slate-400 mb-4">
            <Laptop className="w-6 h-6" />
            <span>⇄</span>
            <Smartphone className="w-6 h-6" />
          </div>

          <h2 className="text-lg font-semibold mb-1">Pair Your Devices</h2>
          <p className="text-sm text-slate-400 mb-5">
            Scan this QR code with your iPhone Camera, or enter the 6-digit PIN on the second device.
          </p>

          {roomCode && (
            <div className="bg-white p-4 rounded-2xl inline-block mb-4">
              <QRCodeSVG value={pairingUrl} size={180} />
            </div>
          )}

          <div className="text-2xl font-mono font-bold tracking-widest text-indigo-400 mb-6">
            {roomCode || '......'}
          </div>

          <div className="border-t border-slate-800 pt-5">
            <label className="block text-xs text-slate-400 mb-2">Or enter PIN from other screen:</label>
            <div className="flex gap-2">
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                placeholder="6-digit PIN"
                value={joinInput}
                onChange={(e) => setJoinInput(e.target.value)}
                className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-4 py-2.5 text-center font-mono tracking-widest focus:outline-none focus:border-indigo-500"
              />
              <button
                onClick={() => bridgeRef.current?.joinRoom(joinInput)}
                className="bg-indigo-600 hover:bg-indigo-500 px-5 py-2.5 rounded-xl font-medium transition"
              >
                Connect
              </button>
            </div>
          </div>
        </div>
      ) : (
        /* CONNECTED WORKSPACE: Files + Bidirectional Clipboard */
        <div className="w-full max-w-2xl space-y-6">

          {/* 1. FILE TRANSFER CARD */}
          <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
            <h2 className="text-sm font-semibold text-slate-300 uppercase tracking-wider mb-3">
              Send Files & Media
            </h2>

            <label
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); handleFiles(e.dataTransfer.files); }}
              className="flex flex-col items-center justify-center border-2 border-dashed border-slate-700 hover:border-indigo-500 rounded-xl p-6 cursor-pointer transition bg-slate-950/50"
            >
              <Upload className="w-8 h-8 text-indigo-400 mb-2" />
              <span className="text-sm font-medium">Tap to choose files or drag & drop here</span>
              <span className="text-xs text-slate-500 mt-1">Photos, Videos, APKs, ZIPs, Docs — Direct P2P</span>
              <input
                type="file"
                multiple
                className="hidden"
                onChange={(e) => handleFiles(e.target.files)}
              />
            </label>

            {/* Live Progress Bar */}
            {activeTransfer && (
              <div className="mt-4 p-3 bg-slate-950 rounded-xl border border-slate-800">
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="truncate max-w-[70%]">
                    {activeTransfer.dir === 'send' ? 'Sending: ' : 'Receiving: '}
                    <strong>{activeTransfer.name}</strong>
                  </span>
                  <span className="text-indigo-400 font-mono">{activeTransfer.pct}%</span>
                </div>
                <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
                  <div
                    className="bg-indigo-500 h-full transition-all duration-150"
                    style={{ width: `${activeTransfer.pct}%` }}
                  />
                </div>
              </div>
            )}

            {/* Received Files Ready to Save */}
            {receivedFiles.length > 0 && (
              <div className="mt-4 space-y-2">
                <p className="text-xs text-slate-400">Received Files:</p>
                {receivedFiles.map((file, idx) => (
                  <div key={idx} className="flex items-center justify-between bg-slate-950 border border-slate-800 px-3.5 py-2.5 rounded-xl">
                    <span className="text-sm truncate max-w-[70%]">{file.name}</span>
                    <a
                      href={file.url}
                      download={file.name}
                      className="flex items-center gap-1.5 text-xs bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 rounded-lg font-medium"
                    >
                      <Download className="w-3.5 h-3.5" /> Save
                    </a>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 2. BIDIRECTIONAL CLIPBOARD / TEXT & LINK STREAM */}
          <section className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-semibold text-slate-300 uppercase tracking-wider">
                Shared Clipboard & Links
              </h2>
              <button
                onClick={handlePasteAndSend}
                className="flex items-center gap-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-indigo-300 px-3 py-1.5 rounded-lg transition"
              >
                <ClipboardPaste className="w-3.5 h-3.5" /> Paste & Send
              </button>
            </div>

            <div className="flex gap-2 mb-4">
              <input
                type="text"
                placeholder="Paste a link, code snippet, or note..."
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSendText()}
                className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm focus:outline-none focus:border-indigo-500"
              />
              <button
                onClick={handleSendText}
                className="bg-indigo-600 hover:bg-indigo-500 px-4 py-2.5 rounded-xl flex items-center gap-1.5 text-sm font-medium"
              >
                <Send className="w-4 h-4" /> Send
              </button>
            </div>

            {/* Live Feed of Shared Text & Links */}
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {messages.length === 0 && (
                <p className="text-xs text-slate-500 text-center py-4">
                  Links and notes you send will appear here instantly on both screens.
                </p>
              )}
              {messages.map((item) => (
                <div
                  key={item.id}
                  className={`p-3 rounded-xl border text-sm flex items-start justify-between gap-3 ${
                    item.sender === 'me'
                      ? 'bg-indigo-950/30 border-indigo-500/20'
                      : 'bg-slate-950 border-slate-800'
                  }`}
                >
                  <div className="break-all">
                    <span className="text-[10px] uppercase tracking-wider text-slate-500 block mb-0.5">
                      {item.sender === 'me' ? 'Sent' : 'From Other Device'}
                    </span>
                    {isUrl(item.text) ? (
                      <a
                        href={item.text}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-indigo-400 underline hover:text-indigo-300"
                      >
                        {item.text}
                      </a>
                    ) : (
                      <span>{item.text}</span>
                    )}
                  </div>

                  <button
                    onClick={() => handleCopy(item.id, item.text)}
                    className="shrink-0 p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
                    title="Copy to clipboard"
                  >
                    {copiedId === item.id ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                  </button>
                </div>
              ))}
            </div>
          </section>

          <div className="text-center">
            <button
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-300"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Reset Connection
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
