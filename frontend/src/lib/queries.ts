import { gql } from '@apollo/client';

// M0 health probe (still valid against the scaffold API).
export const HELLO_QUERY = gql`
  query Hello {
    hello
    health {
      status
      service
      version
    }
  }
`;

// Current user (FR-1.1). Null when the request carries no ID token.
export const ME_QUERY = gql`
  query Me {
    me {
      id
      email
      displayName
      createdAt
    }
  }
`;

export interface MeResult {
  id: string;
  email: string;
  displayName: string | null;
  createdAt: string;
}

// Remaining M1 domain operations (TDD Section 2.1) are not yet wired in the UI.
// Until the domain schema lands, pages use the stub API in ./stub-api.ts,
// which returns the same shapes. When the SDL ships, define the operations
// here, run `npm run codegen`, and swap the stub calls for Apollo hooks.
