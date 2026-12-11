# TOOLS.md - Local Notes

Skills define _how_ tools work. This file is for _your_ specifics — the stuff that's unique to your setup.

## What Goes Here

Things like:

- Camera names and locations
- SSH hosts and aliases
- Preferred voices for TTS
- Speaker/room names
- Device nicknames
- Anything environment-specific

## Examples

```markdown
### Cameras

- living-room → Main area, 180° wide angle
- front-door → Entrance, motion-triggered

### SSH

- home-server → 192.168.1.100, user: admin

### TTS

- Preferred voice: "Nova" (warm, slightly British)
- Default speaker: Kitchen HomePod
```

## Why Separate?

Skills are shared. Your setup is yours. Keeping them apart means you can update skills without losing your notes, and share skills without leaking your infrastructure.

---

Add whatever helps you do your job. This is your cheat sheet.

### 眼镜通道（rokid-openclaw-bridge）回复规则
- 用户从眼镜说话时，**不要跑 exec/grep 查日志**，直接简短回答（每跑一次工具多等 5~15 秒）
- 回复控制在两三句话内，少用 emoji 堆砌（流式逐字发送，长回复等得久）
- 拍照/导航/日程工具可以直接调用（会下发到设备），但文字要短
