const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('dshOrb', {
  // Drag signals only: the main process reads the cursor itself, so no coordinates cross IPC.
  dragPress() {
    ipcRenderer.send('orb:drag-press')
  },
  dragBegin() {
    ipcRenderer.send('orb:drag-begin')
  },
  dragMove(canDock) {
    ipcRenderer.send('orb:drag-move', canDock !== false)
  },
  dragEnd(canDock) {
    return ipcRenderer.invoke('orb:drag-end', canDock !== false)
  },
  unsnap() {
    return ipcRenderer.invoke('orb:unsnap')
  },
  setExpanded(expanded) {
    return ipcRenderer.invoke('orb:expand', Boolean(expanded))
  },
  resizeStart(dir, screenX, screenY) {
    ipcRenderer.send('orb:resize-start', { dir, screenX, screenY })
  },
  resizeMove(screenX, screenY) {
    ipcRenderer.send('orb:resize-move', { screenX, screenY })
  },
  resizeEnd() {
    ipcRenderer.send('orb:resize-end')
  },
  syncStrip() {
    return ipcRenderer.invoke('orb:sync-strip')
  },
  send(text, lassoId) {
    ipcRenderer.send('orb:prompt', text, typeof lassoId === 'string' ? lassoId : undefined)
  },
  answerQuestion(id, answers) {
    ipcRenderer.send('orb:question-answer', { id, answers })
  },
  cancelQuestion(id) {
    ipcRenderer.send('orb:question-cancel', id)
  },
  requestHistory() {
    ipcRenderer.send('orb:history')
  },
  requestStaff() {
    return ipcRenderer.invoke('orb:staff-state')
  },
  requestUsage(sessionId) {
    return ipcRenderer.invoke('orb:usage', sessionId)
  },
  openSession(id) {
    ipcRenderer.send('orb:open', id)
  },
  voiceStart() {
    return ipcRenderer.invoke('orb:voice-http-start')
  },
  voiceStop() {
    return ipcRenderer.invoke('orb:voice-http-stop')
  },
  openAgent(id) {
    ipcRenderer.send('orb:agent-open', id)
  },
  dismissAgent(id) {
    ipcRenderer.send('orb:agent-dismiss', id)
  },
  newSession() {
    ipcRenderer.send('orb:new')
  },
  newSessionInWorkspace(workspaceId) {
    return ipcRenderer.invoke('orb:new-in-workspace', workspaceId)
  },
  setPermission(preset) {
    ipcRenderer.send('orb:permission', preset)
  },
  selectModel(role, selection) {
    ipcRenderer.send('orb:select-model', { role, selection })
  },
  stop() {
    ipcRenderer.send('orb:stop')
  },
  reportPinned(pinned) {
    ipcRenderer.send('orb:pinned', pinned === true)
  },
  reportActivity() {
    ipcRenderer.send('orb:activity')
  },
  lassoStart() {
    ipcRenderer.send('orb:lasso-start')
  },
  lassoPoint() {
    ipcRenderer.send('orb:lasso-point')
  },
  lassoEnd() {
    ipcRenderer.send('orb:lasso-end')
  },
  lassoCancel() {
    ipcRenderer.send('orb:lasso-cancel')
  },
  lassoDismiss(id) {
    ipcRenderer.send('orb:lasso-dismiss', id)
  },
  loadImage(ref, thumb) {
    return ipcRenderer.invoke('orb:load-image', ref, thumb === true)
  },
  previewImage(ref) {
    return ipcRenderer.invoke('orb:preview-image', ref)
  },
  copy(text) {
    ipcRenderer.send('orb:copy', text)
  },
  readClipboard() {
    return ipcRenderer.invoke('orb:read-clipboard')
  },
  openMenu() {
    return ipcRenderer.invoke('orb:menu')
  },
  openMain() {
    ipcRenderer.send('orb:open-main')
  },
  openExternal(url) {
    ipcRenderer.send('orb:open-external', url)
  },
  openPath(filePath) {
    ipcRenderer.send('orb:open-path', filePath)
  },
  tccStatus() {
    return ipcRenderer.invoke('orb:tcc-status')
  },
  openTcc(right) {
    return ipcRenderer.invoke('orb:tcc-open', right)
  },
  // P3 R4a/R4b/R5: window maximize toggle + focus query + quota hover peek.
  windowMaximizeToggle() {
    return ipcRenderer.invoke('orb:window-maximize')
  },
  isFocused() {
    return ipcRenderer.invoke('orb:is-focused')
  },
  quotaPeek(open) {
    return ipcRenderer.invoke('orb:quota-peek', open === true)
  },
  onMaximize(callback) {
    ipcRenderer.on('orb:maximized', (_event, maximized) => callback(maximized === true))
  },
  onBlock(callback) {
    ipcRenderer.on('orb:block', (_event, block) => callback(block))
  },
  onBlockDrop(callback) {
    ipcRenderer.on('orb:block-drop', (_event, key) => callback(key))
  },
  onTurn(callback) {
    ipcRenderer.on('orb:turn', (_event, turn) => callback(turn))
  },
  onStatus(callback) {
    ipcRenderer.on('orb:status', (_event, text) => callback(text))
  },
  onSession(callback) {
    ipcRenderer.on('orb:session', (_event, sessionId) => callback(sessionId))
  },
  onQuestion(callback) {
    ipcRenderer.on('orb:question', (_event, question) => callback(question))
  },
  onQuestionClear(callback) {
    ipcRenderer.on('orb:question-clear', (_event, id) => callback(id))
  },
  onQuestionError(callback) {
    ipcRenderer.on('orb:question-error', (_event, payload) => callback(payload))
  },
  onHistory(callback) {
    ipcRenderer.on('orb:history', (_event, items) => callback(items))
  },
  onAgents(callback) {
    ipcRenderer.on('orb:agents', (_event, items) => callback(items))
  },
  onExpandState(callback) {
    ipcRenderer.on('orb:expand-state', (_event, state) => callback(state))
  },
  onBlur(callback) {
    ipcRenderer.on('orb:blur', () => callback())
  },
  onPermission(callback) {
    ipcRenderer.on('orb:permission', (_event, preset) => callback(preset))
  },
  onModels(callback) {
    ipcRenderer.on('orb:models', (_event, payload) => callback(payload))
  },
  onReset(callback) {
    ipcRenderer.on('orb:reset', () => callback())
  },
  onNewSession(callback) {
    ipcRenderer.on('orb:new-session', (_event, payload) => callback(payload))
  },
  onAvatar(callback) {
    ipcRenderer.on('orb:avatar', (_event, src) => callback(src))
  },
  onAttach(callback) {
    ipcRenderer.on('orb:attach', (_event, text) => callback(text))
  },
  onLassoAttach(callback) {
    ipcRenderer.on('orb:lasso-attach', (_event, payload) => callback(payload))
  },
  onLassoDone(callback) {
    ipcRenderer.on('orb:lasso-done', () => callback())
  },
  onLassoReject(callback) {
    ipcRenderer.on('orb:lasso-reject', () => callback())
  },
  onLassoEnabled(callback) {
    ipcRenderer.on('orb:lasso-enabled', (_event, enabled) => callback(enabled === true))
  },
  onLassoSatellite(callback) {
    ipcRenderer.on('orb:lasso-satellite', (_event, payload) => callback(payload))
  },
  onQuotaRows(callback) {
    ipcRenderer.on('orb:lasso-quota', (_event, payload) => callback(payload))
  },
  onAppearance(callback) {
    ipcRenderer.on('orb:appearance', (_event, appearance) => callback(appearance))
  },
  onPin(callback) {
    ipcRenderer.on('orb:pin', () => callback())
  },
  onUnpin(callback) {
    ipcRenderer.on('orb:unpin', () => callback())
  },
  onVoiceHold(callback) {
    ipcRenderer.on('orb:voice-hold', (_event, hold) => callback(hold === true))
  },
  onVoiceHotkey(callback) {
    ipcRenderer.on('orb:voice-hotkey', (_event, payload) => callback(payload))
  },
  onVoiceMode(callback) {
    ipcRenderer.on('orb:voice-mode', (_event, mode) => callback(mode))
  },
  onVoiceLevel(callback) {
    ipcRenderer.on('orb:voice-level', (_event, level) => callback(level))
  },
  onVoiceSpeech(callback) {
    ipcRenderer.on('orb:voice-speech', (_event, open) => callback(open === true))
  },
  onVoicePrompt(callback) {
    ipcRenderer.on('orb:voice-prompt', (_event, text) => callback(text))
  },
})
