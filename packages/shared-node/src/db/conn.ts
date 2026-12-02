import { connect, connection } from 'mongoose';
import { logError, logInfo, logWarn } from '../util/logger';

connection.on('disconnected', () => logWarn('MongoDB disconnected'));
connection.on('reconnected', () => logInfo('MongoDB reconnected'));
connection.on('error', (err) => logError(err, 'MongoDB connection error'));

// The database name is config so a migration's rollback is one value.
export const connectToServer = async () => {
  await connect(process.env.DATABASE_URL as string, {
    dbName: process.env.DATABASE_NAME || 'justreadcomics',
    serverSelectionTimeoutMS: 10_000
  });
  logInfo({ db: connection.name, host: connection.host }, 'connected to MongoDB');
};

export const isDbConnected = () => connection.readyState === 1;

export const disconnectFromServer = () => connection.close();
