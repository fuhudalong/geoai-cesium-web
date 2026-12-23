/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_TIANDITU_TK?: string
  readonly VITE_CUSTOM_TILE_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
