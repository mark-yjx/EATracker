import secrets

from fastapi import Request, Response

from app.core.config import Settings
from app.core.errors import ApiError
from app.modules.auth.ports import SessionRecord
from app.modules.auth.service import LoginResult, digest


class CookieCredentials:
    def __init__(self, settings: Settings):
        self.settings = settings

    def extract(self, request: Request) -> str | None:
        return request.cookies.get(self.settings.session_cookie)

    def require_origin(self, request: Request) -> None:
        if request.headers.get("origin") not in self.settings.allowed_origins:
            raise ApiError(403, "ORIGIN_DENIED", "Use the authorised application origin.")

    def require_csrf(self, request: Request, session: SessionRecord) -> None:
        self.require_origin(request)
        proof = request.headers.get("x-csrf-token", "")
        cookie = request.cookies.get(self.settings.csrf_cookie, "")
        if (
            not proof
            or len(proof) > 128
            or not secrets.compare_digest(proof, cookie)
            or not secrets.compare_digest(digest(proof), session.csrf_digest)
        ):
            raise ApiError(403, "CSRF_FAILED", "Refresh the page and try again.")

    def set(self, response: Response, result: LoginResult) -> None:
        for name, value, httponly in (
            (self.settings.session_cookie, result.token, True),
            (self.settings.csrf_cookie, result.csrf, False),
        ):
            response.set_cookie(
                name,
                value,
                max_age=self.settings.session_absolute_seconds,
                secure=self.settings.secure_cookies,
                httponly=httponly,
                samesite="lax",
                path="/",
            )

    def clear(self, response: Response) -> None:
        response.delete_cookie(
            self.settings.session_cookie,
            path="/",
            secure=self.settings.secure_cookies,
            httponly=True,
            samesite="lax",
        )
        response.delete_cookie(
            self.settings.csrf_cookie, path="/", secure=self.settings.secure_cookies, samesite="lax"
        )
