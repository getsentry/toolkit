/** Variables that Vercel exposes to Vite builds. Unset in other builds. */
interface ImportMetaEnv {
  readonly VITE_VERCEL_ENV?: string;
  readonly VITE_VERCEL_GIT_COMMIT_SHA?: string;
}
