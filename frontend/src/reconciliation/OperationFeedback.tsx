import type { useFinancialOperation } from './useFinancialOperation.ts'

export default function OperationFeedback({ operation }: { operation: ReturnType<typeof useFinancialOperation> }) {
  return <>
    {operation.error && <p role="alert">{operation.error}</p>}
    {operation.message && <p role="status">{operation.message}</p>}
    {operation.pending && <div role="status"><p>{operation.pending === 'storage-unavailable' ? 'Recovery storage is unavailable. Financial actions are disabled.' : 'The original operation must be recovered before another financial action. Drafts and original allocations are retained.'}</p><button className="button" disabled={operation.busy || operation.pending === 'storage-unavailable'} onClick={() => void operation.recover()}>Recover original operation</button></div>}
    {operation.retry && <button className="button" disabled={operation.busy} onClick={() => void operation.retry!()}>Retry original operation with the same ID</button>}
  </>
}
