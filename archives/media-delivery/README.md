# Historical media server

Recovered SirensVoid media-serving source, including the old application's media access, delivery and cache integration. It expects the original Prisma client, database schema, media layout, sessions and application environment; those are not bundled as a functioning service.

The entry point requires `SV_RESTORE_ARCHIVED_RUNTIME=1` before its own top-level work. Static imported modules are still resolved and evaluated before that check. No media server was launched and no authentication/access-control assurance is claimed by this recovery. Source syntax was checked. Adapt and test it against your own complete application before exposing it to users.

Historical public domains remain contextual references. Credentials, environment files, databases, sessions and media files are excluded.
