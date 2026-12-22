import { useQuery } from '@tanstack/react-query';
import { ApiError, request, type Scenario, type Schema } from './api';

export type ClassApi = {
  scenario: Scenario;
  basePath: string;
  csrf?: string;
  editable: boolean;
  date: string;
};
export type Reload = () => Promise<unknown>;

export function useClassQuery<T>(api: ClassApi, path: string, enabled = true, interval?: number) {
  return useQuery({
    queryKey: ['class-resource', api.scenario, api.basePath, api.csrf, path],
    queryFn: () => request<T>(api.scenario, api.basePath + path),
    enabled,
    refetchInterval: interval,
  });
}

export async function checkOperation<T>(api: ClassApi, operationId: string): Promise<T> {
  try {
    const operation = await request<Schema<'Operation'>>(
      api.scenario,
      api.basePath + '/operations/' + operationId,
    );
    if (operation.state === 'completed' && operation.status && operation.status < 300)
      return operation.result as T;
    if (operation.state === 'completed' && operation.result && 'code' in operation.result) {
      const result = operation.result;
      throw new ApiError(
        result.code,
        'challengeId' in result ? result.challengeId : undefined,
        result.reason,
        operation.status,
      );
    }
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status !== 404 &&
      error.status !== undefined &&
      error.status < 500
    )
      throw error;
  }
  throw new UncertainOperation(operationId);
}

export class UncertainOperation extends Error {
  constructor(public operationId: string) {
    super('UNKNOWN_OPERATION');
  }
}

export async function writeClass<T>(
  api: ClassApi,
  path: string,
  method: string,
  body: { operationId: string },
) {
  try {
    return await request<T>(api.scenario, api.basePath + path, method, body, api.csrf);
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.code !== 'OPERATION_PENDING' &&
      error.status !== undefined &&
      error.status < 500
    )
      throw error;
    // Only class-scoped writes have an operations lookup.
    if (api.basePath === '/api/v1/admin') throw new UncertainOperation(body.operationId);
    return checkOperation<T>(api, body.operationId);
  }
}
