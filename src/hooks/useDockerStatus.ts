import { useCallback, useState } from 'react';
import type { DockerSystemInfo } from '../types';
import { fetchDockerSystemStatus } from '../utils/apiBridge';

const INITIAL_DOCKER_INFO: DockerSystemInfo = {
  dockerAvailable: true,
  daemonVersion: '26.1.4-ce',
  operatingSystem: 'Linux x86_64',
  totalContainers: 4,
  runningContainers: 0,
  socketPath: '/tmp/clawdock.sock',
  environment: 'linux_native',
};

export function useDockerStatus() {
  const [dockerInfo, setDockerInfo] = useState<DockerSystemInfo>(INITIAL_DOCKER_INFO);
  const [dockerStatusChecked, setDockerStatusChecked] = useState(false);

  const refreshDockerStatus = useCallback(async () => {
    try {
      const data = await fetchDockerSystemStatus();
      if (data) {
        setDockerInfo((prev) => {
          if (
            prev.dockerAvailable === data.dockerAvailable &&
            prev.simulated === data.simulated &&
            prev.socketConnected === data.socketConnected &&
            prev.daemonVersion === data.daemonVersion &&
            prev.operatingSystem === data.operatingSystem &&
            prev.totalContainers === data.totalContainers &&
            prev.runningContainers === data.runningContainers &&
            prev.socketPath === data.socketPath &&
            prev.environment === data.environment
          ) {
            return prev;
          }
          return data;
        });
        setDockerStatusChecked(true);
      }
    } catch {
      // Preserve last known status on transient fetch failures
    }
  }, []);

  const isSimulatedMode =
    dockerStatusChecked &&
    (dockerInfo.simulated === true ||
      !dockerInfo.dockerAvailable ||
      dockerInfo.environment === 'mock_simulation');

  return {
    dockerInfo,
    setDockerInfo,
    dockerStatusChecked,
    isSimulatedMode,
    refreshDockerStatus,
  };
}
