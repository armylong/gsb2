package protocol

// Role identifies which half of a connection an endpoint is. Stream IDs are
// allocated by the initiator of a stream and parity follows the role.
type Role int

const (
	RoleClient Role = iota
	RoleServer
)

func (r Role) String() string {
	if r == RoleClient {
		return "client"
	}
	return "server"
}

// peer returns the role of the endpoint on the other side.
func (r Role) peer() Role {
	if r == RoleClient {
		return RoleServer
	}
	return RoleClient
}

// parity reports whether a stream ID belongs to streams initiated by this role.
func (r Role) parity(id uint32) bool {
	return (id%2 == 1) == (r == RoleClient)
}

// firstStreamID is the smallest stream ID this role may initiate.
func (r Role) firstStreamID() uint32 {
	if r == RoleClient {
		return 1
	}
	return 2
}

// maxStreamID is the largest legal stream identifier (31 bits).
const maxStreamID = 1<<31 - 1
