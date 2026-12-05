/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Game server for online play, e.g. ws://192.168.1.10:2567 (empty = offline unless ?server=). */
  readonly VITE_SERVER_URL?: string;
}
