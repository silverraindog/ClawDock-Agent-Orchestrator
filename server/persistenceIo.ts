import fs from 'fs';
import path from 'path';
import {
  ALLOWED_SKILL_AGENT_IDS,
  SAFE_SKILL_ID_RE,
  normalizeAgentSkill,
} from '../src/data/agentDefaultSkills';
import type { AgentInstalledSkill } from '../src/types';

export interface PersistenceIoDeps {
  stateFilePath: string;
  getAgentStates: () => Record<string, any>;
  setAgentStates: (next: Record<string, any>) => void;
  getAgentSkillsStore: () => Record<string, AgentInstalledSkill[]>;
  getSystemUpdatesStore: () => any[];
  setSystemUpdatesStore: (next: any[]) => void;
  getAgentImageForVersion: (agentId: string, version: string) => string;
}

export function createPersistenceIo(deps: PersistenceIoDeps) {
  function loadPersistentState() {
    try {
      const currentAgentStates = deps.getAgentStates();
      const agentSkillsStore = deps.getAgentSkillsStore();
      let systemUpdatesStore = deps.getSystemUpdatesStore();

      if (fs.existsSync(deps.stateFilePath)) {
        const data = JSON.parse(fs.readFileSync(deps.stateFilePath, 'utf8'));
        if (data && data.agentStates) {
          deps.setAgentStates({ ...currentAgentStates, ...data.agentStates });
        }
        if (data && data.agentSkillsStore && typeof data.agentSkillsStore === 'object') {
          for (const aid of ALLOWED_SKILL_AGENT_IDS) {
            const savedList = data.agentSkillsStore[aid];
            if (Array.isArray(savedList)) {
              agentSkillsStore[aid] = savedList
                .filter((s: any) => s && typeof s.id === 'string' && SAFE_SKILL_ID_RE.test(s.id))
                .map((s: any) => normalizeAgentSkill(aid, s));
            }
          }
        }
        if (data && data.dockerPaths) {
          try {
            const pathsFile = path.join(process.cwd(), 'data', 'clawdock', 'docker_paths.json');
            fs.mkdirSync(path.dirname(pathsFile), { recursive: true });
            fs.writeFileSync(pathsFile, JSON.stringify(data.dockerPaths, null, 2), 'utf8');
          } catch {}
        }
        if (data && Array.isArray(data.systemUpdatesStore)) {
          const savedMap = new Map<string, any>(data.systemUpdatesStore.map((u: any) => [u.id, u]));
          systemUpdatesStore = systemUpdatesStore.map((item) => {
            const saved = savedMap.get(item.id);
            if (saved) {
              return {
                ...item,
                currentVersion: saved.currentVersion || item.currentVersion,
                latestVersion: saved.latestVersion || item.latestVersion,
                status: saved.status || item.status,
                lastChecked: saved.lastChecked || item.lastChecked,
              };
            }
            return item;
          });

          for (const s of data.systemUpdatesStore) {
            if (!systemUpdatesStore.some((u) => u.id === s.id)) {
              systemUpdatesStore.push(s);
            }
          }
          deps.setSystemUpdatesStore(systemUpdatesStore);
        }
      }

      const nextAgentStates = deps.getAgentStates();
      const latestUpdates = deps.getSystemUpdatesStore();
      for (const [id, st] of Object.entries(nextAgentStates)) {
        const matchingUpdate = latestUpdates.find((u) => u.targetId === id && u.status === 'up_to_date');
        if (matchingUpdate) {
          (st as any).version = matchingUpdate.currentVersion;
          (st as any).dockerImage = deps.getAgentImageForVersion(id, matchingUpdate.currentVersion);
          st.status = 'running';
        } else {
          const currentVer = (st as any).version || 'v1.0.0';
          if (!(st as any).dockerImage) {
            (st as any).dockerImage = deps.getAgentImageForVersion(id, currentVer);
          }
        }

        if ((id === 'picoclaw' || id === 'openclaw' || id === 'zeroclaw' || id === 'hermes-agent') && st.containerId) {
          if (id === 'openclaw' || id === 'picoclaw' || id === 'hermes-agent') {
            st.status = 'running';
          }
        }
      }
    } catch (e) {
      console.error('Failed to load persistent state:', e);
    }
  }

  function savePersistentState() {
    try {
      fs.mkdirSync(path.dirname(deps.stateFilePath), { recursive: true });
      let dockerPaths = {};
      const pathsFile = path.join(process.cwd(), 'data', 'clawdock', 'docker_paths.json');
      try {
        if (fs.existsSync(pathsFile)) {
          dockerPaths = JSON.parse(fs.readFileSync(pathsFile, 'utf8'));
        }
      } catch {}

      fs.writeFileSync(
        deps.stateFilePath,
        JSON.stringify(
          {
            agentStates: deps.getAgentStates(),
            agentSkillsStore: deps.getAgentSkillsStore(),
            systemUpdatesStore: deps.getSystemUpdatesStore(),
            dockerPaths,
            updatedAt: new Date().toISOString(),
          },
          null,
          2
        ),
        'utf8'
      );
    } catch (e) {
      console.error('Failed to save persistent state:', e);
    }
  }

  return { loadPersistentState, savePersistentState };
}
