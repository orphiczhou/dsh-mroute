#!/usr/bin/env bash
# install-on-a.sh — 在 A（协调者 Linux 主机，默认 192.168.3.23）上部署 3093 HTTP 写口
#
# 设计原则：可回滚、可 dry-run、幂等、token 不回显、绝不静默开无鉴权端口。
# 在 A 上、以运行 dsh-lan-a 的同一用户执行（不需要 root；只有可选的防火墙步骤需要 sudo -n）。
#
# 用法：
#   ./install-on-a.sh --dry-run                 # 只打印将要做的事
#   ./install-on-a.sh                           # 从 stdin 读 token（不回显），全量部署
#   LAN_SCHED_TOKEN=... ./install-on-a.sh       # 从环境读 token
#   ./install-on-a.sh --token-file /secure/path # 从 600 文件读 token（推荐）
#
# 参数：
#   --src DIR          插件源码目录（默认：本脚本上一级的 plugin-lan-scheduler/）
#   --install-dir DIR  A 上的安装目录（默认 /home/$USER/dsh-lan-scheduler；用户可覆盖）
#   --unit NAME        systemd user unit（默认 dsh-lan-a）
#   --host IP          写口绑定地址（默认 192.168.3.23；必须是私网字面量）
#   --port N           写口端口（默认 3093）
#   --env-file PATH    写口 env 文件（默认 ~/.config/dsh-lan-scheduler/http-write.env）
#   --open-firewall    尝试用 sudo -n 放行 3093（ufw/firewalld）；失败则只打印命令
#   --skip-verify      不跑本机健康检查（不推荐）
#   --dry-run          只打印，不落盘、不重启
#
# 回滚：见 --dry-run 末尾打印，或 README.md §回滚。

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="${SCRIPT_DIR%/deploy}/"
INSTALL_DIR="/home/${USER:-orphic}/dsh-lan-scheduler"
UNIT="dsh-lan-a"
HOST="192.168.3.23"
PORT="3093"
ENV_FILE=""
OPEN_FIREWALL=0
SKIP_VERIFY=0
DRY_RUN=0
TOKEN_FILE=""

die() { echo "ERROR: $*" >&2; exit 1; }
say() { printf '\n== %s ==\n' "$*"; }
run() {
  if [ "$DRY_RUN" = 1 ]; then
    printf '  [dry-run] %s\n' "$*"
  else
    printf '  $ %s\n' "$*"
    "$@"
  fi
}

while [ $# -gt 0 ]; do
  case "$1" in
    --src) SRC="${2%/}/"; shift 2 ;;
    --install-dir) INSTALL_DIR="${2%/}"; shift 2 ;;
    --unit) UNIT="$2"; shift 2 ;;
    --host) HOST="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --env-file) ENV_FILE="$2"; shift 2 ;;
    --token-file) TOKEN_FILE="$2"; shift 2 ;;
    --open-firewall) OPEN_FIREWALL=1; shift ;;
    --skip-verify) SKIP_VERIFY=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) sed -n '2,40p' "$0"; exit 0 ;;
    *) die "未知参数：$1（--help 看用法）" ;;
  esac
done

[ -n "$ENV_FILE" ] || ENV_FILE="${HOME}/.config/dsh-lan-scheduler/http-write.env"
PARENT="$(dirname "$INSTALL_DIR")"
BASE="$(basename "$INSTALL_DIR")"

say "0. 前置检查"
command -v systemctl >/dev/null || die "没有 systemctl（A 应该是 Linux + systemd user）"
[ -f "${SRC}lib/http-write-api.js" ] || die "源码不完整：${SRC}lib/http-write-api.js 不存在（先同步本仓库到 A）"
[ -f "${SRC}lib/scheduler.js" ] || die "源码不完整：${SRC}lib/scheduler.js 不存在"
[ -f "$INSTALL_DIR/lib/scheduler.js" ] || die "安装目录不存在或不是插件目录：$INSTALL_DIR（用 --install-dir 指定）"
systemctl --user list-unit-files "$UNIT.service" >/dev/null 2>&1 || \
  echo "  WARN: 找不到 user unit ${UNIT}.service；若实际 unit 名不同，用 --unit 指定（本次仍继续，重启会失败）"
if command -v ss >/dev/null 2>&1 && ss -ltn 2>/dev/null | grep -qE ":${PORT}\b"; then
  echo "  WARN: 端口 ${PORT} 已被监听（ss 显示）。若就是本插件旧实例可忽略；否则先确认。"
else
  echo "  port ${PORT}: 当前未被监听（或 ss 不可用）"
fi

# ---- token：只从文件/env/stdin 读，绝不回显，绝不进命令行参数 ----
TOKEN=""
if [ -n "$TOKEN_FILE" ]; then
  [ -f "$TOKEN_FILE" ] || die "--token-file 不存在：$TOKEN_FILE"
  TOKEN="$(sed -n 's/^LAN_SCHED_TOKEN=//p' "$TOKEN_FILE" | head -n1)"
elif [ -n "${LAN_SCHED_TOKEN:-}" ]; then
  TOKEN="$LAN_SCHED_TOKEN"
elif [ -t 0 ]; then
  printf '输入写口 token（不回显，直接回车=自动生成）：'
  read -r -s IN_TOKEN || true
  printf '\n'
  TOKEN="${IN_TOKEN:-}"
else
  TOKEN="$(cat)"
fi
if [ -z "$TOKEN" ]; then
  if command -v openssl >/dev/null 2>&1; then
    TOKEN="$(openssl rand -base64 48 | tr -d '\n=+/' | cut -c1-48)"
  else
    TOKEN="$(head -c 48 /dev/urandom | base64 | tr -d '\n=+/' | cut -c1-48)"
  fi
  echo "  已自动生成 48 字符 token（只写入 ${ENV_FILE}，本脚本不打印明文）"
fi
[ "${#TOKEN}" -ge 16 ] || die "token 太短（<16 字符），拒绝部署"

say "1. 备份现有安装（失败即停，不动现场）"
STAMP="$(date +%F-%H%M%S)"
BACKUP="${INSTALL_DIR}.bak-${STAMP}.tgz"
run tar czf "$BACKUP" -C "$PARENT" "$BASE"
echo "  备份：$BACKUP"

say "2. 同步插件代码（lib/*.js + package.json + cordis.patch.yml）"
run install -m 644 "${SRC}lib/scheduler.js" "$INSTALL_DIR/lib/scheduler.js"
[ -f "${SRC}lib/http-write-api.js" ] && run install -m 644 "${SRC}lib/http-write-api.js" "$INSTALL_DIR/lib/http-write-api.js"
[ -f "${SRC}lib/index.js" ] && run install -m 644 "${SRC}lib/index.js" "$INSTALL_DIR/lib/index.js"
[ -f "${SRC}package.json" ] && run install -m 644 "${SRC}package.json" "$INSTALL_DIR/package.json"
[ -f "${SRC}cordis.patch.yml" ] && run install -m 644 "${SRC}cordis.patch.yml" "$INSTALL_DIR/cordis.patch.yml"

say "3. 写 token env 文件（600，不进仓库/日志/命令行）"
ENV_DIR="$(dirname "$ENV_FILE")"
run mkdir -p "$ENV_DIR"
if [ "$DRY_RUN" = 1 ]; then
  echo "  [dry-run] 写入 ${ENV_FILE}（LAN_SCHED_TOKEN=<redacted>，LAN_SCHED_HTTP=1，chmod 600）"
else
  umask 077
  printf 'LAN_SCHED_TOKEN=%s\nLAN_SCHED_HTTP=1\n' "$TOKEN" > "$ENV_FILE"
  chmod 700 "$ENV_DIR"; chmod 600 "$ENV_FILE"
  echo "  已写：${ENV_FILE}（600）"
fi

say "4. 安装 systemd drop-in（EnvironmentFile 指向上面 600 文件）"
DROPIN_DIR="${HOME}/.config/systemd/user/${UNIT}.d"
run mkdir -p "$DROPIN_DIR"
if [ "$DRY_RUN" = 1 ]; then
  echo "  [dry-run] 写入 ${DROPIN_DIR}/10-lan-sched-http.conf（EnvironmentFile=${ENV_FILE}）"
else
  cat > "${DROPIN_DIR}/10-lan-sched-http.conf" <<EOF
[Service]
EnvironmentFile=${ENV_FILE}
EOF
  chmod 600 "${DROPIN_DIR}/10-lan-sched-http.conf"
  echo "  已写：${DROPIN_DIR}/10-lan-sched-http.conf"
fi

say "5. 重启 ${UNIT}（只动 A 的协调者 DSH）"
run systemctl --user daemon-reload
run systemctl --user restart "${UNIT}.service"
if [ "$DRY_RUN" = 0 ]; then
  sleep 2
  systemctl --user is-active "${UNIT}.service" || die "${UNIT} 未 active；看 journalctl --user -u ${UNIT} -n 50"
  echo "  ${UNIT}: active"
fi

say "6. 防火墙（可选；未开 --open-firewall 时只打印命令）"
FW_CMDS=(
  "sudo ufw allow from 192.168.3.0/24 to any port ${PORT} proto tcp"
  "sudo firewall-cmd --permanent --add-port=${PORT}/tcp && sudo firewall-cmd --reload"
)
if [ "$OPEN_FIREWALL" = 1 ] && command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
  if command -v ufw >/dev/null 2>&1 && sudo -n ufw status 2>/dev/null | grep -q "Status: active"; then
    run sudo -n ufw allow from 192.168.3.0/24 to any port "${PORT}" proto tcp
  elif command -v firewall-cmd >/dev/null 2>&1; then
    run sudo -n firewall-cmd --permanent --add-port="${PORT}/tcp"
    run sudo -n firewall-cmd --reload
  else
    echo "  未检测到 active 的 ufw/firewalld；跳过。若 3093 从别的机器连不上，手动放行："
    printf '    %s\n' "${FW_CMDS[@]}"
  fi
else
  echo "  未自动改防火墙。若是 Ubuntu/ufw 或 firewalld，手动执行其中一条："
  printf '    %s\n' "${FW_CMDS[@]}"
fi

if [ "$SKIP_VERIFY" = 0 ]; then
  say "7. 健康检查（A 本机）"
  if [ "$DRY_RUN" = 1 ]; then
    echo "  [dry-run] curl -fsS http://127.0.0.1:${PORT}/health"
    echo "  [dry-run] curl -s -o /dev/null -w '%{http_code}' http://${HOST}:${PORT}/tasks   # 期望 401"
  else
    command -v curl >/dev/null || die "没有 curl，无法健康检查（--skip-verify 可跳过）"
    HEALTH="$(curl -fsS --max-time 5 "http://127.0.0.1:${PORT}/health")" || die "127.0.0.1:${PORT}/health 失败：写口未起来。看 journalctl --user -u ${UNIT} -n 80"
    echo "  /health: ${HEALTH}"
    case "$HEALTH" in
      *'"role":"lan-scheduler-write"'*) echo "  role 正确" ;;
      *) die "/health 返回里没有 role=lan-scheduler-write，拒绝继续" ;;
    esac
    CODE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://${HOST}:${PORT}/tasks")"
    [ "$CODE" = "401" ] || die "无 token POST/GET /tasks 期望 401，实际 ${CODE}；写口可能未鉴权，立即回滚"
    echo "  无 token /tasks -> 401（鉴权生效）"
    echo "  LAN 地址 /health: $(curl -fsS --max-time 5 "http://${HOST}:${PORT}/health" | head -c 200)"
  fi
fi

say "完成。后续验证（在任意有 token 的机器上）："
cat <<EOF
  node deploy/verify-write.mjs --base http://${HOST}:${PORT} --token-file <把 ${ENV_FILE} 拷到本机并 chmod 600>
  # 或 LAN_SCHED_TOKEN=... node deploy/verify-write.mjs --base http://${HOST}:${PORT}

给桌面 DSH 的 personal-core 配置（profile cordis.patch.yml 的 lan 段）：
  allow_write: true
  write_base_url: http://${HOST}:${PORT}
  token_ref: <凭据名>   # 或 token: 明文（会告警）

回滚：
  systemctl --user stop ${UNIT}
  tar xzf ${BACKUP} -C ${PARENT}
  systemctl --user daemon-reload && systemctl --user start ${UNIT}
  # 若还想彻底关闭：从 drop-in 删掉 EnvironmentFile 或把 LAN_SCHED_HTTP=0，再 daemon-reload+restart
EOF
