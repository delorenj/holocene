import { IndexedDbWithdrawalStore, AuthenticatedWithdrawalTransport, withdrawalBearerRequest } from '../src/withdrawal-io'
import { WithdrawalAuthority } from '../src/withdrawal'
import { CredentialEpoch } from '../src/withdrawal-credential'
import { WithdrawalReceiptController } from '../src/withdrawal-receipts'
Object.assign(window, { IndexedDbWithdrawalStore, AuthenticatedWithdrawalTransport, withdrawalBearerRequest, WithdrawalAuthority, CredentialEpoch, WithdrawalReceiptController, fixtureReady: true })
