'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

interface SpeechResultEvent {
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface SpeechRecognizer {
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechRecognizerConstructor = new () => SpeechRecognizer;

function findRecognizer(): SpeechRecognizerConstructor | undefined {
  const scope = window as unknown as {
    SpeechRecognition?: SpeechRecognizerConstructor;
    webkitSpeechRecognition?: SpeechRecognizerConstructor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

const subscribeToNothing = () => () => {};

export function useDictation(onPhrase: (phrase: string) => void) {
  const supported = useSyncExternalStore(
    subscribeToNothing,
    () => Boolean(findRecognizer()),
    () => false,
  );
  const [listening, setListening] = useState(false);
  const session = useRef<SpeechRecognizer | null>(null);

  useEffect(() => () => session.current?.stop(), []);

  const start = () => {
    const Recognizer = findRecognizer();
    if (!Recognizer) return;
    const recognizer = new Recognizer();
    recognizer.continuous = true;
    recognizer.interimResults = false;
    recognizer.onresult = (event) => {
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const phrase = event.results[index][0].transcript.trim();
        if (phrase) onPhrase(phrase);
      }
    };
    recognizer.onend = () => {
      session.current = null;
      setListening(false);
    };
    session.current = recognizer;
    recognizer.start();
    setListening(true);
  };

  const toggle = () => (session.current ? session.current.stop() : start());

  return { supported, listening, toggle };
}
