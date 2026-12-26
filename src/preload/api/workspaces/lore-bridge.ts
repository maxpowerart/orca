import { ipcRenderer } from 'electron'
import type { LoreApi } from '../../../shared/lore/lore-types'

export const loreApi: LoreApi = {
  projectInfo: (args) => ipcRenderer.invoke('lore:projectInfo', args),
  branches: (args) => ipcRenderer.invoke('lore:branches', args),
  cancelCreate: (args) => ipcRenderer.invoke('lore:cancelCreate', args),
  checkRemoval: (args) => ipcRenderer.invoke('lore:checkRemoval', args),
  takeInterrupted: () => ipcRenderer.invoke('lore:takeInterrupted')
}
