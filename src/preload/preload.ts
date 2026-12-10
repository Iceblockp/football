import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopApi } from '../shared/models';

const api: DesktopApi = {
  license: {
    status: () => ipcRenderer.invoke('license:status'),
    activate: (key) => ipcRenderer.invoke('license:activate', key),
  },
  data: {
    load: () => ipcRenderer.invoke('data:load'),
    save: (store) => ipcRenderer.invoke('data:save', store),
    backup: (store) => ipcRenderer.invoke('data:backup', store),
    exportCsv: (rows) => ipcRenderer.invoke('report:csv', rows),
    exportPdf: (title, html, options) => ipcRenderer.invoke('report:pdf', title, html, options),
    exportPdfAuto: (title, html) => ipcRenderer.invoke('report:pdf:auto', title, html),
  },
  transfer: {
    export: (payload) => ipcRenderer.invoke('transfer:export', payload),
    import: () => ipcRenderer.invoke('transfer:import'),
  },
  apiFootball: {
    hasKey: () => ipcRenderer.invoke('api-football:has-key'),
    saveKey: (key) => ipcRenderer.invoke('api-football:save-key', key),
    getConfig: () => ipcRenderer.invoke('api-football:get-config'),
    saveConfig: (config) => ipcRenderer.invoke('api-football:save-config', config),
    test: () => ipcRenderer.invoke('api-football:test'),
    fixturesByDate: (date) => ipcRenderer.invoke('api-football:fixtures-date', date),
  },
  ai: {
    getConfig: () => ipcRenderer.invoke('ai:get-config'),
    syncServerConfig: () => ipcRenderer.invoke('ai:sync-server-config'),
    saveConfig: (input) => ipcRenderer.invoke('ai:save-config', input),
    test: () => ipcRenderer.invoke('ai:test'),
    generate: (request) => ipcRenderer.invoke('ai:generate', request),
  },
  viber: {
    selectGroup: (groupName) => ipcRenderer.invoke('viber:select-group', groupName),
    sendFile: (groupName, filePath) => ipcRenderer.invoke('viber:send-file', groupName, filePath),
  },
  teamVoice: {
    save: (teamId, audio) => ipcRenderer.invoke('team-voice:save', teamId, audio),
    load: (teamId) => ipcRenderer.invoke('team-voice:load', teamId),
    copy: (sourceTeamId, targetTeamId) => ipcRenderer.invoke('team-voice:copy', sourceTeamId, targetTeamId),
    remove: (teamId) => ipcRenderer.invoke('team-voice:remove', teamId),
  },
  commonVoice: {
    save: (key, audio) => ipcRenderer.invoke('common-voice:save', key, audio),
    load: (key) => ipcRenderer.invoke('common-voice:load', key),
    remove: (key) => ipcRenderer.invoke('common-voice:remove', key),
  },
};
contextBridge.exposeInMainWorld('footballPos', api);
