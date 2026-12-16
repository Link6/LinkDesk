// @ts-check
/** @import { FailureCode } from '../../contracts/ipc.ts' */

/** @satisfies {Record<FailureCode, true>} */
const codes = {
  INVALID_REQUEST:true, INVALID_RESPONSE:true, CONNECTION_FAILED:true, CONNECTION_TIMEOUT:true,
  AUTH_FAILED:true, SESSION_CLOSED:true, ENGINE_EXITED:true, TRANSFER_FAILED:true,
  STORAGE_ERROR:true, UPDATE_FAILED:true, CANCELLED:true, WINDOW_EXITED:true, OPERATION_FAILED:true
}

/** @param {unknown} value @returns {value is FailureCode} */
function isFailureCode(value) {
  return typeof value === 'string' && Object.hasOwn(codes, value)
}

/** @param {FailureCode} code @param {string} message */
function operationError(code, message) {
  return Object.assign(Error(message), { code })
}

module.exports = { isFailureCode, operationError }
