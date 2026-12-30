from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pymongo.errors import DuplicateKeyError

from app.database import get_db
from app.schemas.auth import (
    AuthTokenResponse,
    LoginRequest,
    RegisterRequest,
    UserResponse,
)
from app.utils.auth import (
    create_access_token,
    get_current_user,
    hash_password,
    serialize_user,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.post(
    "/register",
    response_model=AuthTokenResponse,
    status_code=status.HTTP_201_CREATED,
)
async def register(payload: RegisterRequest) -> dict[str, Any]:
    """Register a new RoadPulse user ('user' or 'authority')."""
    db = get_db()
    email_normalized = payload.email.strip().lower()

    existing = await db["users"].find_one({"email": email_normalized}, {"_id": 1})
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists",
        )

    user_doc = {
        "name": payload.name.strip(),
        "email": email_normalized,
        "password_hash": hash_password(payload.password),
        "role": payload.role,
        "created_at": datetime.now(timezone.utc),
    }

    try:
        result = await db["users"].insert_one(user_doc)
    except DuplicateKeyError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists",
        ) from exc

    user_doc["_id"] = result.inserted_id
    user_data = serialize_user(user_doc)
    token = create_access_token(
        user_id=user_data["id"],
        email=user_data["email"],
        role=user_data["role"],
    )
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": user_data,
    }


@router.post("/login", response_model=AuthTokenResponse)
async def login(payload: LoginRequest) -> dict[str, Any]:
    """Authenticate an existing user and issue a JWT bearer token."""
    db = get_db()
    email_normalized = payload.email.strip().lower()

    user_doc = await db["users"].find_one({"email": email_normalized})
    if user_doc is None or not verify_password(payload.password, user_doc["password_hash"]):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )

    user_data = serialize_user(user_doc)
    token = create_access_token(
        user_id=user_data["id"],
        email=user_data["email"],
        role=user_data["role"],
    )
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": user_data,
    }


@router.get("/me", response_model=UserResponse)
async def me(current_user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    """Return the profile of the currently authenticated user."""
    return serialize_user(current_user)
