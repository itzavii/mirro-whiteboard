import React, { useRef, useState } from 'react';
import { Mic, MicOff } from 'lucide-react';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface VoiceToStickyButtonProps {
  disabled: boolean;
  onCreateSticky: (text: string) => void;
}

export const VoiceToStickyButton: React.FC<VoiceToStickyButtonProps> = ({
  disabled,
  onCreateSticky,
}) => {
  const win = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  const SpeechCtor = win.SpeechRecognition ?? win.webkitSpeechRecognition;
  const supported = Boolean(SpeechCtor);

  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const finalTextRef = useRef('');

  const stopAndCommit = () => {
    recognitionRef.current?.stop();
    setListening(false);
    const text = (finalTextRef.current || transcript).trim();
    if (text) {
      onCreateSticky(text);
    }
    finalTextRef.current = '';
    setTranscript('');
  };

  const toggleVoice = () => {
    if (!SpeechCtor || disabled) return;

    if (listening) {
      stopAndCommit();
      return;
    }

    const rec = new SpeechCtor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';
    finalTextRef.current = '';
    setTranscript('');

    rec.onresult = (event) => {
      let full = '';
      for (let i = 0; i < event.results.length; i += 1) {
        full += event.results[i][0].transcript + ' ';
      }
      const trimmed = full.trim();
      finalTextRef.current = trimmed;
      setTranscript(trimmed);
    };

    rec.onerror = () => {
      setListening(false);
    };

    rec.onend = () => {
      setListening(false);
      const text = finalTextRef.current.trim();
      if (text) {
        onCreateSticky(text);
        finalTextRef.current = '';
        setTranscript('');
      }
    };

    recognitionRef.current = rec;
    rec.start();
    setListening(true);
  };

  return (
    <div className="relative">
      <button
        type="button"
        disabled={disabled || !supported}
        onClick={toggleVoice}
        title={
          !supported
            ? 'Speech recognition not supported in this browser'
            : listening
              ? 'Stop dictation & create sticky'
              : 'Voice-to-Sticky note'
        }
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
          listening
            ? 'bg-rose-600 border-rose-600 text-white animate-pulse'
            : 'border-slate-200 text-slate-700 hover:bg-slate-100'
        }`}
      >
        {listening ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
        <span className="hidden sm:inline">
          {listening ? 'Stop & Drop' : 'Voice Note'}
        </span>
      </button>

      {listening && (
        <div className="absolute right-0 mt-2 w-64 p-3 bg-slate-900 text-white text-xs rounded-xl shadow-xl z-40">
          <div className="font-semibold text-rose-300 mb-1">Listening...</div>
          <div className="text-slate-100">
            {transcript || 'Speak now to dictate a sticky note...'}
          </div>
        </div>
      )}
    </div>
  );
};
