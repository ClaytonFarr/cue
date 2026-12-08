"""The front model's and the condenser's backend: Claude through the Claude Agent SDK (Max plan), and helpers."""

import asyncio
import tempfile
from collections.abc import AsyncIterator

from loguru import logger


def _text(content) -> str:
    if isinstance(content, str):
        return content
    return " ".join(p.get("text", "") for p in content if isinstance(p, dict))


class ClaudeBackend:
    """Claude through the Claude Agent SDK, signed in with the Max plan on this Mac. No tools."""

    def __init__(self, model: str, system_prompt: str):
        from claude_agent_sdk import ClaudeAgentOptions, ClaudeSDKClient

        self._options = ClaudeAgentOptions(
            model=model,
            system_prompt=system_prompt,
            tools=[],
            mcp_servers={},
            strict_mcp_config=True,  # do not load the user's MCP servers or claude.ai connectors
            setting_sources=[],
            include_partial_messages=True,
            cwd=tempfile.gettempdir(),
        )
        self._client = ClaudeSDKClient(self._options)
        self._connected = False
        self._dirty = False  # an interrupted reply is still in the client's stream

    async def _ensure(self):
        if not self._connected:
            await self._client.connect()
            self._connected = True
        if self._dirty:
            from claude_agent_sdk import ResultMessage

            try:
                async with asyncio.timeout(5):
                    async for msg in self._client.receive_response():
                        if isinstance(msg, ResultMessage):
                            break
            except TimeoutError:
                logger.warning("Claude: drain after interrupt timed out")
            self._dirty = False

    async def reply(self, text: str) -> AsyncIterator[str]:
        from claude_agent_sdk import StreamEvent

        await self._ensure()
        await self._client.query(text)
        self._dirty = True
        async for msg in self._client.receive_response():
            if isinstance(msg, StreamEvent):
                ev = msg.event
                if ev.get("type") == "content_block_delta" and ev["delta"].get("type") == "text_delta":
                    yield ev["delta"]["text"]
        self._dirty = False

    async def cancel(self):
        if self._connected and self._dirty:
            try:
                await self._client.interrupt()
            except Exception as e:
                logger.warning(f"Claude interrupt failed: {e}")


SPEAKING_RATE = 15.0  # characters a second: Kokoro af_heart read 196 characters in 12.85 s (Round 3)


def heard_part(reply: str, played_secs: float) -> str:
    """The start of the reply he likely heard, from how long it played, cut at a word."""
    n = int(played_secs * SPEAKING_RATE)
    if n < 3:
        return ""
    if n >= len(reply):
        return reply.strip()
    cut = reply[:n]
    return (cut[: cut.rfind(" ")] if " " in cut else cut).strip() + "…"
