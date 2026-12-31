from datetime import date, datetime
from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


def web_url(value, image=False, endpoint=False):
    if not value:
        return value
    if image and value.startswith("/media/"):
        import re
        if not re.fullmatch(r"/media/[a-f0-9]{24}\.webp", value):
            raise ValueError("站内图片需使用上传接口返回的地址")
        return value
    parsed = urlsplit(value)
    if parsed.scheme not in ("https", "http") or not parsed.hostname or parsed.username or parsed.password or any(ord(c) < 32 for c in value):
        raise ValueError("请输入不含用户名或密码的 http(s) 地址")
    if endpoint and (parsed.query or parsed.fragment):
        raise ValueError("接口地址不能带查询参数或锚点，请将密钥填入专用字段")
    if endpoint and parsed.port not in (None, 80, 443, 8080, 8443):
        raise ValueError("检测接口仅支持 80、443、8080、8443 端口")
    return value.rstrip("/")


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Credentials(StrictModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=False)
    username: str = Field(min_length=3, max_length=64, pattern=r"^[a-zA-Z0-9_.-]+$")
    password: str = Field(min_length=12, max_length=128)
    # Password whitespace is significant.
    @field_validator("password", mode="before")
    @classmethod
    def password_text(cls, value):
        return value


class Setup(Credentials):
    token: str = Field(min_length=20, max_length=200)


class PasswordChange(StrictModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=False)
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=12, max_length=128)


class Timed(StrictModel):
    enabled: bool = True
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    order: int = Field(default=0, ge=-10000, le=10000)

    @model_validator(mode="after")
    def dates(self):
        for value in (self.starts_at, self.ends_at):
            if value and value.tzinfo is None:
                raise ValueError("时间必须包含时区")
        if self.starts_at and self.ends_at and self.ends_at <= self.starts_at:
            raise ValueError("结束时间必须晚于开始时间")
        return self


class Announcement(Timed):
    title: str = Field(min_length=1, max_length=100)
    content: str = Field(min_length=1, max_length=1500)
    link: str = Field(default="", max_length=500)
    placement: Literal["all", "home"] = "all"
    pinned: bool = False
    tone: Literal["info", "warning", "success"] = "info"
    background_color: str = Field(default="", pattern=r"^(#[0-9a-fA-F]{6})?$")
    text_color: str = Field(default="", pattern=r"^(#[0-9a-fA-F]{6})?$")
    display_mode: Literal["banner", "popup"] = "banner"
    icon: str = Field(default="", max_length=500)
    display_date: date | None = None
    button_text: str = Field(default="查看详情", min_length=1, max_length=30)

    @field_validator("icon")
    @classmethod
    def icon_url(cls, value):
        return web_url(value, image=True)

    @field_validator("link")
    @classmethod
    def link_url(cls, value):
        if value.startswith("/") and not value.startswith("//") and "\\" not in value and not any(ord(c) < 32 for c in value):
            return value
        return web_url(value)


class ModelDiscovery(StrictModel):
    base_url: str = Field(min_length=8, max_length=500)
    protocol: Literal["openai", "anthropic"] = "openai"
    api_key: str | None = Field(default=None, max_length=1000)
    station_id: str | None = Field(default=None, max_length=100)
    key_id: str | None = Field(default=None, max_length=100)

    @field_validator("base_url")
    @classmethod
    def base(cls, value):
        return web_url(value, endpoint=True)


class PublicModelDiscovery(ModelDiscovery):
    api_key: str = Field(min_length=1, max_length=1000)


class StationOrder(StrictModel):
    order: int = Field(ge=-10000, le=10000)


class StationKey(StrictModel):
    id: str | None = Field(default=None, min_length=1, max_length=100)
    name: str = Field(default="检测 Key", min_length=1, max_length=80)
    api_key: str | None = Field(default=None, max_length=1000)
    models: list[str] = Field(default_factory=list, max_length=30)
    enabled: bool = True
    model_scope: Literal["bound", "all"] = "all"
    protocol: Literal["inherit", "openai", "anthropic"] = "inherit"
    base_url: str = Field(default="", max_length=500)

    @field_validator("base_url")
    @classmethod
    def base(cls, value):
        return web_url(value, endpoint=True)

    @field_validator("models")
    @classmethod
    def model_names(cls, value):
        values = list(dict.fromkeys(v.strip() for v in value))
        if any(not v or len(v) > 150 or any(ord(c) < 32 for c in v) for v in values):
            raise ValueError("模型名不能为空、过长或包含控制字符")
        return values

    @field_validator("api_key")
    @classmethod
    def key_text(cls, value):
        if value and any(ord(c) < 32 or ord(c) == 127 for c in value):
            raise ValueError("密钥不能包含换行或控制字符")
        return value or None


class Station(StrictModel):
    name: str = Field(min_length=1, max_length=80)
    base_url: str = Field(min_length=8, max_length=500)
    website_url: str = Field(default="", max_length=500)
    logo: str = Field(default="", max_length=500)
    description: str = Field(default="", max_length=1500)
    order: int = Field(default=0, ge=-10000, le=10000)
    models: list[str] = Field(min_length=1, max_length=30)
    protocol: Literal["openai", "anthropic"] = "openai"
    visible: bool = True
    enabled: bool = True
    api_key: str | None = Field(default=None, max_length=1000)
    api_keys: list[StationKey] | None = Field(default=None, max_length=20)
    clear_key: bool = False
    daily_calls: int = Field(default=60, ge=0, le=100000)
    daily_tokens: int = Field(default=60000, ge=0, le=100000000)
    baselines: dict[str, float] = Field(default_factory=dict, max_length=30)
    degradation_threshold: float = Field(default=20, ge=5, le=100)

    @field_validator("base_url")
    @classmethod
    def base(cls, value):
        return web_url(value, endpoint=True)

    @field_validator("logo")
    @classmethod
    def image(cls, value):
        return web_url(value, True)

    @field_validator("website_url")
    @classmethod
    def website(cls, value):
        return web_url(value)

    @field_validator("models")
    @classmethod
    def model_names(cls, value):
        values = list(dict.fromkeys(v.strip() for v in value))
        if any(not v or len(v) > 150 or any(ord(c) < 32 for c in v) for v in values):
            raise ValueError("模型名不能为空、过长或包含控制字符")
        return values

    @model_validator(mode="after")
    def valid_baselines(self):
        if self.api_keys is not None:
            if self.api_key:
                raise ValueError("请使用单 Key 或多 Key 字段之一")
            if any(model not in self.models for key in self.api_keys for model in key.models):
                raise ValueError("Key 绑定的模型必须在本站模型 ID 列表中")
        if any(k not in self.models or not 0 <= v <= 100 for k, v in self.baselines.items()):
            raise ValueError("基线需对应已登记模型，分数应在 0–100 之间")
        return self


class Ad(Timed):
    name: str = Field(min_length=1, max_length=80)
    title: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=250)
    link: str = Field(min_length=8, max_length=500)
    image: str = Field(default="", max_length=500)
    placement: Literal["intro_card", "intro_banner", "hero", "banner", "footer", "masthead", "left", "right", "top_bottom", "full", "inline", "dock"] = "hero"
    side: Literal["left", "right"] = "left"
    booking_status: Literal["draft", "reserved", "published", "paused", "cancelled"] = "published"
    advertiser: str = Field(default="", max_length=120)
    contact: str = Field(default="", max_length=250)
    internal_note: str = Field(default="", max_length=2000)
    billing_unit: Literal["day", "week", "month"] = "day"
    contract_cents: int | None = Field(default=None, ge=0, le=10000000000)
    received_cents: int = Field(default=0, ge=0, le=10000000000)

    @model_validator(mode="after")
    def payment(self):
        if self.contract_cents is not None and self.received_cents > self.contract_cents:
            raise ValueError("实收金额不能超过合同金额")
        return self

    @field_validator("link")
    @classmethod
    def link_url(cls, value):
        return web_url(value)

    @field_validator("image")
    @classmethod
    def image_url(cls, value):
        return web_url(value, True)


class Run(StrictModel):
    publish_mode: Literal["review", "auto"] = "review"
    station_id: str = Field(min_length=1, max_length=100)
    model: str = Field(min_length=1, max_length=150)
    kind: Literal["site_basic", "site_ability", "site_logic", "site_code", "site_qa", "site_candy", "site_relay", "site_trace", "site_pelican", "site_all", "protocol", "ability", "combined", "pelican"] = "site_basic"
    pelican_mode: Literal["svg", "html2d", "three"] = "html2d"
    difficulty: Literal["easy", "medium", "hard"] = "medium"
    count: int = Field(default=10, ge=1, le=30)
    candy_count: int = Field(default=20, ge=1, le=30)
    models: list[str] | None = Field(default=None, min_length=1, max_length=30)
    kinds: list[str] | None = Field(default=None, min_length=1, max_length=10)

    @model_validator(mode="after")
    def grouped_targets(self):
        if self.models is not None:
            if len(set(self.models)) != len(self.models) or any(not m.strip() or len(m) > 150 or any(ord(c) < 32 for c in m) for m in self.models):
                raise ValueError("请选择不重复的有效模型 ID")
            self.model = self.models[0]
        if self.kinds is not None:
            allowed = {"site_basic", "site_ability", "site_logic", "site_code", "site_qa", "site_candy", "site_relay", "site_trace", "site_pelican", "site_all"}
            if len(set(self.kinds)) != len(self.kinds) or not set(self.kinds) <= allowed:
                raise ValueError("请选择不重复的本站测试项目")
            if "site_all" in self.kinds and len(self.kinds) != 1 or "site_basic" in self.kinds and set(self.kinds) & {"site_ability", "site_logic", "site_code", "site_qa"}:
                raise ValueError("全部测试或基础四项已包含对应子项目，请勿重复勾选")
            self.kind = self.kinds[0]
        if len(self.models or [self.model]) * len(self.kinds or [self.kind]) > 100:
            raise ValueError("每站最多 100 个模型与测试组合")
        return self


class Schedule(Run):
    name: str = Field(min_length=1, max_length=100)
    schedule_mode: Literal["interval", "once", "daily"] = "interval"
    daily_time: str = Field(default="", pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$|^$")
    interval_minutes: int = Field(default=360, ge=1, le=43200)
    enabled: bool = True
    # Start at an explicit time; subsequent runs use the fixed interval.
    first_run: datetime | None = None

    @model_validator(mode="before")
    @classmethod
    def active_timing(cls, value):
        if not isinstance(value, dict):
            return value
        value = dict(value)
        mode = value.get("schedule_mode", "interval")
        if mode != "interval":
            value.pop("interval_minutes", None)
        if mode != "daily":
            value["daily_time"] = ""
        else:
            value["first_run"] = None
        return value

    @model_validator(mode="after")
    def timing_required(self):
        if self.schedule_mode == "once" and not self.first_run:
            raise ValueError("指定时间执行一次时，请填写执行日期和时间")
        if self.schedule_mode == "daily" and not self.daily_time:
            raise ValueError("每天执行时，请填写北京时间的执行时刻")
        return self

    @field_validator("first_run")
    @classmethod
    def zoned(cls, value):
        if value and value.tzinfo is None:
            raise ValueError("时间必须包含时区")
        return value


class ScheduleBatch(StrictModel):
    schedules: list[Schedule] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def unique_targets(self):
        ids = [(item.station_id, item.model) for item in self.schedules]
        if len(set(ids)) != len(ids):
            raise ValueError("同一批计划不能重复选择相同中转站和模型")
        return self


class Settings(StrictModel):
    daily_calls: int = Field(ge=0, le=1000000)
    daily_tokens: int = Field(ge=0, le=1000000000)
    output_token_limit: int | None = Field(default=None, ge=0, le=1048576, strict=True)
    paused: bool = False


class Review(StrictModel):
    status: Literal["draft", "published", "rejected"]
    note: str = Field(default="", max_length=1500)
