import { Server } from 'socket.io';
import { userFromToken } from './auth.js';
import { config } from './config.js';
import { registerUserSocket } from './sessions.js';

let io;
export function initRealtime(httpServer) {
  io = new Server(httpServer, { cors: { origin: corsOrigin() } });
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (token) {
      const u = await userFromToken(token);
      if (!u) return next(new Error('unauthorized'));
      socket.data.user = u;
      socket.data.authToken = token;
    }
    next(); // tokenless sockets are citizens tracking an incident
  });
  io.on('connection', socket => {
    const u = socket.data.user;
    if (u) {
      registerUserSocket(socket, u.id);
      socket.join('role:' + u.role);
      if (u.teamId) socket.join('team:' + u.teamId);
      const recheck = setInterval(async () => {
        if (!await userFromToken(socket.data.authToken)) socket.disconnect(true);
      }, 5 * 60 * 1000);
      recheck.unref?.();
      socket.once('disconnect', () => clearInterval(recheck));
    }
    socket.on('track', id => {
      if (typeof id === 'string' && /^RR-[A-Z0-9]{8}$/.test(id.toUpperCase())) socket.join('track:' + id.toUpperCase());
    });
  });
  return io;
}
export const emit = (room, event, payload) => io?.to(room).emit(event, payload);

export function corsOrigin() {
  const fixed = ['https://localhost', 'capacitor://localhost', 'http://localhost', ...config.allowedOrigins];
  return (origin, cb) => {
    if (!origin || config.env !== 'production' || fixed.includes(origin)) return cb(null, true);
    cb(null, false);
  };
}
