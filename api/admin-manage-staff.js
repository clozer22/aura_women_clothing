import { createClient } from '@supabase/supabase-js';
import { getSupabaseServerClient } from './_lib/supabaseServer.js';

export default async function handler(req, res) {
  // CORS Headers
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,POST');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization'
  );

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    const rawServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    const serviceRoleKey = rawServiceKey && !rawServiceKey.includes('YOUR_') ? rawServiceKey : null;
    const anonKey =
      process.env.VITE_SUPABASE_ANON_KEY ||
      process.env.SUPABASE_ANON_KEY;
    const supabaseUrl =
      process.env.VITE_SUPABASE_URL ||
      process.env.SUPABASE_URL ||
      'https://pcmlleeuxbymomjxhwlv.supabase.co';

    // Administrative Authentication Verification
    const authHeader = req.headers.authorization || req.headers.Authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const callerHeaders = token ? { Authorization: `Bearer ${token}` } : {};

    const supabase = getSupabaseServerClient(serviceRoleKey || anonKey, callerHeaders);
    if (!supabase) {
      return res.status(500).json({ error: 'Supabase configuration missing' });
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const action = body.action || req.query?.action || 'list';

    let callerUser = null;
    let callerProfile = null;
    let isSuperAdminCaller = false;

    if (token) {
      const { data: authUserData, error: authUserErr } = await supabase.auth.getUser(token);
      if (!authUserErr && authUserData?.user) {
        callerUser = authUserData.user;
        const { data: profData } = await supabase
          .from('admin_profiles')
          .select('id, role, is_active')
          .eq('id', callerUser.id)
          .maybeSingle();

        callerProfile = profData || null;
        if (callerProfile?.is_active === true && callerProfile?.role === 'Super Admin') {
          isSuperAdminCaller = true;
        }
      }
    }

    // Check if any admin profiles exist yet (only valid when service role key can bypass RLS)
    let isBootstrapping = false;
    if (serviceRoleKey) {
      const { count: profileCount } = await supabase
        .from('admin_profiles')
        .select('*', { count: 'exact', head: true });
      isBootstrapping = profileCount === 0;
    }

    // Enforce administrative authentication if not bootstrapping
    if (!isBootstrapping) {
      if (!callerUser) {
        return res.status(401).json({
          error: 'Unauthorized: Valid administrative session bearer token required.',
        });
      }
      if (!callerProfile || callerProfile.is_active !== true) {
        return res.status(403).json({
          error: 'Forbidden: Caller is not an active authorized administrator.',
        });
      }
    }

    // 1. LIST ALL STAFF & ADMIN PROFILES
    if (action === 'list') {
      const { data: staffList, error: listErr } = await supabase
        .from('admin_profiles')
        .select('*')
        .order('created_at', { ascending: false });

      if (listErr) {
        console.warn('admin_profiles list notice:', listErr.message);
        return res.status(200).json({ staff: [] });
      }

      return res.status(200).json({ staff: staffList || [] });
    }

    // 2. CREATE NEW STAFF ACCOUNT (Restricted to Super Administrators)
    if (action === 'create') {
      if (!isBootstrapping && !isSuperAdminCaller) {
        return res.status(403).json({
          error: 'Forbidden: Only Super Administrators (@superadmin.com) can provision staff accounts.',
        });
      }

      const { email, password, name, role = 'Admin', role_title = 'Staff', permissions } = body;

      if (!email || !password) {
        return res.status(400).json({ error: 'Email and password are required' });
      }

      const cleanEmail = email.trim().toLowerCase();
      if (!cleanEmail.endsWith('@admin.com') && !cleanEmail.endsWith('@superadmin.com')) {
        return res.status(400).json({
          error: 'Admin emails must end with either @admin.com or @superadmin.com',
        });
      }

      if (password.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters' });
      }

      const assignedRole = cleanEmail.endsWith('@superadmin.com') ? 'Super Admin' : (role || 'Admin');
      const defaultPermissions = assignedRole === 'Super Admin'
        ? ['dashboard', 'products', 'orders', 'reviews', 'customize', 'profile']
        : (permissions && Array.isArray(permissions) && permissions.length > 0
            ? permissions
            : ['dashboard', 'orders']);

      // 1. Primary: Use database RPC to atomically provision user & profile
      try {
        const { data: rpcProfile, error: rpcErr } = await supabase.rpc('admin_create_staff_user', {
          new_email: cleanEmail,
          new_password: password,
          new_name: name || (cleanEmail.split('@')[0]),
          new_role: assignedRole,
          new_role_title: role_title || (assignedRole === 'Super Admin' ? 'Super Administrator' : 'Staff Specialist'),
          new_permissions: defaultPermissions,
        });

        if (!rpcErr && rpcProfile) {
          return res.status(200).json({
            success: true,
            message: `Account for ${cleanEmail} created successfully.`,
            staff: rpcProfile,
          });
        }

        if (rpcErr && !rpcErr.message.includes('function') && !rpcErr.message.includes('not found')) {
          return res.status(400).json({ error: rpcErr.message });
        }
      } catch (rpcEx) {
        console.warn('RPC create notice:', rpcEx.message);
      }

      // 2. Fallback: If serviceRoleKey is present, use admin auth API
      if (serviceRoleKey) {
        const { data: authData, error: authErr } = await supabase.auth.admin.createUser({
          email: cleanEmail,
          password: password,
          email_confirm: true,
          user_metadata: {
            full_name: name || 'Staff Member',
            role: assignedRole,
          },
        });

        if (authErr) {
          return res.status(400).json({ error: authErr.message });
        }

        const profilePayload = {
          id: authData?.user?.id,
          email: cleanEmail,
          name: name || (cleanEmail.split('@')[0]),
          role: assignedRole,
          role_title: role_title || (assignedRole === 'Super Admin' ? 'Super Administrator' : 'Staff Specialist'),
          permissions: defaultPermissions,
          is_active: true,
          updated_at: new Date().toISOString(),
        };

        const { data: newProfile, error: profErr } = await supabase
          .from('admin_profiles')
          .upsert(profilePayload, { onConflict: 'email' })
          .select()
          .single();

        if (profErr) {
          return res.status(400).json({ error: `Staff created, but profile update failed: ${profErr.message}` });
        }

        return res.status(200).json({
          success: true,
          message: `Account for ${cleanEmail} created successfully.`,
          staff: newProfile || profilePayload,
        });
      }

      return res.status(400).json({
        error: 'Unable to provision staff account. Please verify database connectivity.',
      });
    }

    // 3. UPDATE GRANULAR PERMISSIONS
    if (action === 'update-permissions') {
      const { staffId, permissions } = body;
      if (!staffId || !Array.isArray(permissions)) {
        return res.status(400).json({ error: 'staffId and permissions array are required' });
      }

      const { data, error } = await supabase
        .from('admin_profiles')
        .update({
          permissions: permissions,
          updated_at: new Date().toISOString(),
        })
        .eq('id', staffId)
        .select()
        .single();

      if (error) {
        return res.status(400).json({ error: error.message });
      }

      return res.status(200).json({
        success: true,
        message: 'Staff permissions updated successfully',
        staff: data,
      });
    }

    // 4. TOGGLE ACTIVE STATUS
    if (action === 'toggle-status') {
      const { staffId, isActive } = body;
      if (!staffId || typeof isActive !== 'boolean') {
        return res.status(400).json({ error: 'staffId and boolean isActive are required' });
      }

      const { data, error } = await supabase
        .from('admin_profiles')
        .update({
          is_active: isActive,
          updated_at: new Date().toISOString(),
        })
        .eq('id', staffId)
        .select()
        .single();

      if (error) {
        return res.status(400).json({ error: error.message });
      }

      return res.status(200).json({
        success: true,
        message: `Staff status updated to ${isActive ? 'Active' : 'Suspended'}`,
        staff: data,
      });
    }

    // 5. DELETE STAFF PROFILE
    if (action === 'delete') {
      const { staffId } = body;
      if (!staffId) {
        return res.status(400).json({ error: 'staffId is required' });
      }

      if (!isBootstrapping && !isSuperAdminCaller) {
        return res.status(403).json({ error: 'Forbidden: Only Super Administrators can delete staff accounts' });
      }

      // Use RPC to cleanly remove from both auth.users and admin_profiles
      try {
        const { error: rpcErr } = await supabase.rpc('admin_delete_staff_account', {
          staff_id: staffId,
        });
        if (!rpcErr) {
          return res.status(200).json({
            success: true,
            message: 'Staff account removed successfully',
          });
        }
      } catch (rpcEx) {
        console.warn('RPC delete notice:', rpcEx.message);
      }

      if (serviceRoleKey) {
        try {
          await supabase.auth.admin.deleteUser(staffId);
        } catch (authDelErr) {
          console.warn('Auth user delete notice:', authDelErr.message);
        }
      }

      const { error } = await supabase
        .from('admin_profiles')
        .delete()
        .eq('id', staffId);

      if (error) {
        return res.status(400).json({ error: error.message });
      }

      return res.status(200).json({
        success: true,
        message: 'Staff account removed successfully',
      });
    }

    return res.status(400).json({ error: `Unsupported action: ${action}` });
  } catch (err) {
    console.error('admin-manage-staff error:', err);
    return res.status(500).json({ error: err.message || 'Internal server error' });
  }
}
