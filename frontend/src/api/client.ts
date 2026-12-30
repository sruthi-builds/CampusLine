/**
 * Central CampusLine Backend V1 API entrypoint.
 * Re-exports the `/api/v1` HTTP core, multipart/download utilities, WebSocket manager,
 * verbatim Backend V1 types, and domain services.
 */
export * from './http';
export * from './multipart';
export * from './wsClient';
export * from './types';
export * from './services';
