// Solo lo que usa la app. `npm run build` lo empaqueta en public/identity.js
export { getUser, handleAuthCallback, login, logout, onAuthChange, refreshSession, requestPasswordRecovery, signup, updateUser } from '@netlify/identity';
