from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.config import get_settings
from app.database import close_db, connect_db, ensure_indexes, get_db
from app.routes import analytics as analytics_routes
from app.routes import auth as auth_routes
from app.routes import journeys as journeys_routes
from app.routes import segments as segments_routes
from app.services.ml_engine import get_model_info, load_models

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    """Manage MongoDB connection lifecycle, indexes, and ML model loading."""
    load_models()
    db = await connect_db()
    try:
        await ensure_indexes(db)
    except Exception as exc:
        logger.warning("Could not ensure MongoDB indexes during startup: %s", exc)

    try:
        yield
    finally:
        await close_db()


def create_app() -> FastAPI:
    settings = get_settings()
    origins = settings.cors_origins_list
    allow_credentials = "*" not in origins

    application = FastAPI(
        title="RoadPulse API",
        version="2.0.0",
        lifespan=lifespan,
    )

    application.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_credentials=allow_credentials,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @application.get("/")
    async def root() -> dict[str, str]:
        return {
            "project": "RoadPulse",
            "message": "RoadPulse API is running",
            "docs": "/docs",
        }

    @application.get("/api/health")
    async def health():
        try:
            db = get_db()
            await db.command("ping")
            model_info = get_model_info()
            models_loaded = bool(
                model_info.get("rf_loaded") and model_info.get("kmeans_loaded")
            )
            return {
                "status": "ok",
                "database": "connected",
                "db_name": settings.MONGODB_DB_NAME,
                "ml_models_loaded": models_loaded,
                "scoring_source": model_info.get("scoring_source"),
            }
        except Exception as exc:
            logger.error("MongoDB health ping failed: %s", exc)
            return JSONResponse(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                content={
                    "status": "error",
                    "database": "disconnected",
                    "db_name": settings.MONGODB_DB_NAME,
                    "detail": str(exc),
                },
            )

    application.include_router(auth_routes.router)
    application.include_router(journeys_routes.router)
    application.include_router(segments_routes.router)
    application.include_router(analytics_routes.router)
    application.include_router(analytics_routes.admin_router)

    return application


app = create_app()
