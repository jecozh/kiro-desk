import { createContext, useContext } from 'react';

/**
 * Set around a transcript that belongs to no chat (a session another program made). What the
 * transcript shows is fixed text: no workspace file links, no subagent fetches, and a widget
 * cannot send a prompt, because there is no chat to send it to.
 */
const ReadOnlyTranscript = createContext(false);

export const ReadOnlyTranscriptProvider = ReadOnlyTranscript.Provider;

export const useReadOnlyTranscript = (): boolean => useContext(ReadOnlyTranscript);
