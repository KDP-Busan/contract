# 로컬 실행 스크립트가 공통으로 읽는 도구 경로.
# `wsl.exe -- bash script.sh` 처럼 .bashrc를 읽지 않는 셸에서도 solana, anchor, node를 찾게 한다.
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
for dir in "$HOME/.avm/bin" "$HOME/.local/share/solana/install/active_release/bin"; do
  case ":$PATH:" in *":$dir:"*) ;; *) [ -d "$dir" ] && PATH="$dir:$PATH" ;; esac
done
export PATH
if [ -s "$HOME/.nvm/nvm.sh" ]; then
  export NVM_DIR="$HOME/.nvm"
  . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
  nvm use --lts >/dev/null 2>&1 || true
fi
