declare module 'cloudflare:test' {
  interface ProvidedEnv {
    DB: D1Database;
    YOUTUBE_API_KEY: string;
    YOUTUBE_UPLOADS_PLAYLIST_ID: string;
    GOOGLE_CLIENT_ID: string;
    GOOGLE_CLIENT_SECRET: string;
    OWNER_EMAIL: string;
    ALLOWED_EMAILS: string;
    TOKEN_ENC_KEY: string;
  }
}

declare module '*?raw' {
  const content: string;
  export default content;
}
