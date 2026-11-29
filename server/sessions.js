const socketsByUser = new Map();

export function registerUserSocket(socket, userId) {
  let sockets = socketsByUser.get(userId);
  if (!sockets) socketsByUser.set(userId, sockets = new Set());
  sockets.add(socket);
  socket.once('disconnect', () => {
    sockets.delete(socket);
    if (sockets.size === 0) socketsByUser.delete(userId);
  });
}

export function disconnectUser(userId) {
  const sockets = socketsByUser.get(userId);
  if (!sockets) return;
  for (const socket of [...sockets]) socket.disconnect(true);
  socketsByUser.delete(userId);
}
