import { IndexedDbWithdrawalStore, AuthenticatedWithdrawalTransport, withdrawalBearerRequest } from '../src/withdrawal-io'
import { WithdrawalAuthority } from '../src/withdrawal'
Object.assign(window, { IndexedDbWithdrawalStore, AuthenticatedWithdrawalTransport, withdrawalBearerRequest, WithdrawalAuthority, fixtureReady: true })
