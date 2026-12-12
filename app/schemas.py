"""배포 요청은 이미지, 확장 규모 및 제한된 실행 계약만 받는다."""

from __future__ import annotations

import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

NAME = r"^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$"
PATH = r"[a-z0-9]+(?:[._-][a-z0-9]+)*"
REGISTRY = r"(?:[a-z0-9]+(?:-[a-z0-9]+)*\.)+[a-z][a-z0-9-]*"
REPOSITORY = rf"{REGISTRY}/(?:{PATH}/)*{PATH}"
IMAGE = rf"({REPOSITORY})(?::([A-Za-z0-9_][a-zA-Z0-9_.-]{{0,127}})|@sha256:([0-9a-f]{{64}}))"
PROFILE = {
    "small": (100, 128, 300, 256),
    "medium": (250, 256, 750, 512),
    "large": (500, 512, 1500, 1024),
}


class DeskError(Exception):
    def __init__(self, code: str, message: str, status: int = 400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)


class DeployRequest(Strict):
    name: str = Field(pattern=NAME, min_length=1, max_length=50)
    image: str = Field(min_length=6, max_length=330)
    replicas: int = Field(default=2, ge=0, le=30)
    port: int = Field(default=8080, ge=1024, le=65535)
    profile: Literal["small", "medium", "large"] = "small"

    @field_validator("image")
    @classmethod
    def image_name(cls, value):
        match = re.fullmatch(IMAGE, value, re.ASCII)
        if (
            not match
            or len(match.group(1)) > 240
            or (match.group(2) or "").lower() == "latest"
        ):
            raise ValueError("사용할 수 없는 이미지 참조입니다.")
        return value


class Target(Strict):
    name: str = Field(pattern=NAME, max_length=50)
    version: str = Field(min_length=1, max_length=160, pattern=r"^[A-Za-z0-9_.:/+=-]+$")


class Update(Target):
    image: str = Field(min_length=6, max_length=330)
    replicas: int = Field(ge=0, le=30)
    port: int = Field(ge=1024, le=65535)
    profile: Literal["small", "medium", "large"]


class Confirmation(Strict):
    phrase: str = Field(min_length=1, max_length=130)
