from __future__ import annotations

import logging

import certifi
from pymongo import ASCENDING, GEOSPHERE, AsyncMongoClient
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import OperationFailure

from app.config import get_settings

logger = logging.getLogger(__name__)

RAW_BATCHES_TTL_SECONDS = 7 * 86400      # 7 days
SENSOR_WINDOWS_TTL_SECONDS = 30 * 86400  # 30 days

_client: AsyncMongoClient | None = None
_db: AsyncDatabase | None = None


async def connect_db() -> AsyncDatabase:
    """Initialize the global AsyncMongoClient and select the configured database."""
    global _client, _db

    if _db is not None:
        return _db

    settings = get_settings()
    _client = AsyncMongoClient(
        settings.MONGODB_URI,
        tlsCAFile=certifi.where(),
        serverSelectionTimeoutMS=5000,
    )
    _db = _client[settings.MONGODB_DB_NAME]

    logger.info("Initialized MongoDB client for database '%s'", settings.MONGODB_DB_NAME)
    return _db


async def close_db() -> None:
    """Close the global AsyncMongoClient if initialized."""
    global _client, _db

    if _client is not None:
        await _client.close()
        logger.info("Closed MongoDB client connection")

    _client = None
    _db = None


def get_db() -> AsyncDatabase:
    """Return the active AsyncDatabase instance."""
    if _db is None:
        raise RuntimeError("Database is not initialized. Call connect_db() first.")
    return _db


async def _ensure_ttl_index(
    db: AsyncDatabase,
    collection_name: str,
    field: str,
    expire_after_seconds: int,
    index_name: str,
) -> None:
    """Create a TTL index gracefully, handling pre-existing non-TTL conflicts."""
    collection = db[collection_name]
    try:
        await collection.create_index(
            [(field, ASCENDING)],
            expireAfterSeconds=expire_after_seconds,
            name=index_name,
        )
    except OperationFailure as exc:
        if exc.code in (85, 86):  # IndexOptionsConflict / IndexKeySpecsConflict
            logger.warning(
                "TTL index conflict on %s.%s (%s). Attempting collMod update.",
                collection_name,
                field,
                exc.code,
            )
            try:
                await db.command(
                    {
                        "collMod": collection_name,
                        "index": {
                            "keyPattern": {field: 1},
                            "expireAfterSeconds": expire_after_seconds,
                        },
                    }
                )
            except Exception as mod_exc:
                logger.warning(
                    "Could not modify existing index on %s.%s to TTL (%s). "
                    "Drop the conflicting index manually if auto-expiry is needed.",
                    collection_name,
                    field,
                    mod_exc,
                )
        else:
            raise


async def ensure_indexes(db: AsyncDatabase | None = None) -> None:
    """Create required indexes idempotently across all RoadPulse collections."""
    target_db = db if db is not None else get_db()

    # users: unique index on email
    await target_db["users"].create_index(
        [("email", ASCENDING)],
        unique=True,
        name="idx_users_email_unique",
    )

    # journeys: (user_id, started_at) and status
    await target_db["journeys"].create_index(
        [("user_id", ASCENDING), ("started_at", ASCENDING)],
        name="idx_journeys_user_started_at",
    )
    await target_db["journeys"].create_index(
        [("status", ASCENDING)],
        name="idx_journeys_status",
    )

    # sensor_windows: (journey_id, window_start), unique idempotency key, and 30-day TTL
    await target_db["sensor_windows"].create_index(
        [("journey_id", ASCENDING), ("window_start", ASCENDING)],
        name="idx_sensor_windows_journey_start",
    )
    await target_db["sensor_windows"].create_index(
        [
            ("journey_id", ASCENDING),
            ("batch_id", ASCENDING),
            ("window_index", ASCENDING),
        ],
        unique=True,
        name="idx_sensor_windows_idempotency_unique",
    )
    await _ensure_ttl_index(
        target_db,
        "sensor_windows",
        "created_at",
        SENSOR_WINDOWS_TTL_SECONDS,
        "idx_sensor_windows_created_at_ttl",
    )

    # raw_batches: unique (journey_id, batch_id) and 7-day TTL
    await target_db["raw_batches"].create_index(
        [("journey_id", ASCENDING), ("batch_id", ASCENDING)],
        unique=True,
        name="idx_raw_batches_journey_batch_unique",
    )
    await _ensure_ttl_index(
        target_db,
        "raw_batches",
        "created_at",
        RAW_BATCHES_TTL_SECONDS,
        "idx_raw_batches_created_at_ttl",
    )

    # road_segments: 2dsphere geometry and unique segment_key (permanent)
    await target_db["road_segments"].create_index(
        [("geometry", GEOSPHERE)],
        name="idx_road_segments_geometry_2dsphere",
    )
    await target_db["road_segments"].create_index(
        [("segment_key", ASCENDING)],
        unique=True,
        name="idx_road_segments_key_unique",
    )

    # health_history: (segment_id, recorded_at) (permanent)
    await target_db["health_history"].create_index(
        [("segment_id", ASCENDING), ("recorded_at", ASCENDING)],
        name="idx_health_history_segment_recorded_at",
    )

    # defects: 2dsphere location (permanent)
    await target_db["defects"].create_index(
        [("location", GEOSPHERE)],
        name="idx_defects_location_2dsphere",
    )

    logger.info("MongoDB indexes ensured")
