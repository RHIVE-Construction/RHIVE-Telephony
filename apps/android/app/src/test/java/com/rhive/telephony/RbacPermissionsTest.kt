package com.rhive.telephony

import com.rhive.telephony.domain.UserRole
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RbacPermissionsTest {

    @Test
    fun ownerAdminHasFullSovereignPermissions() {
        val role = UserRole.fromApiValue("owner_admin")
        assertEquals(UserRole.OWNER_ADMIN, role)
        assertTrue(role.canManageTeam())
        assertTrue(role.canConfigureDidRouting())
        assertTrue(role.canViewAllApprovals())
        assertTrue(role.canApproveItem(userUid = "uid_michael", assignedToUid = "uid_other"))
        assertTrue(role.canTriggerHoneyDispatch())
    }

    @Test
    fun officeDispatcherCanViewAndApproveAllQueueItemsButCannotManageTeamOrDids() {
        val role = UserRole.fromApiValue("office_dispatcher")
        assertEquals(UserRole.OFFICE_DISPATCHER, role)
        assertFalse(role.canManageTeam())
        assertFalse(role.canConfigureDidRouting())
        assertTrue(role.canViewAllApprovals())
        assertTrue(role.canApproveItem(userUid = "uid_kara", assignedToUid = "uid_rep_1"))
        assertTrue(role.canTriggerHoneyDispatch())
    }

    @Test
    fun fieldRepIsStrictlyScopedToAssignedApprovals() {
        val role = UserRole.fromApiValue("field_rep")
        assertEquals(UserRole.FIELD_REP, role)
        assertFalse(role.canManageTeam())
        assertFalse(role.canConfigureDidRouting())
        assertFalse(role.canViewAllApprovals())
        assertTrue(role.canApproveItem(userUid = "uid_rep_1", assignedToUid = "uid_rep_1"))
        assertFalse(role.canApproveItem(userUid = "uid_rep_1", assignedToUid = "uid_rep_2"))
        assertFalse(role.canApproveItem(userUid = "uid_rep_1", assignedToUid = null))
        assertTrue(role.canTriggerHoneyDispatch())
    }

    @Test
    fun unknownOrBlankRoleFailsClosedToFieldRep() {
        assertEquals(UserRole.FIELD_REP, UserRole.fromApiValue(null))
        assertEquals(UserRole.FIELD_REP, UserRole.fromApiValue(""))
        assertEquals(UserRole.FIELD_REP, UserRole.fromApiValue("super_root_admin"))
    }
}
