;; Browser suspension adapter. Four grounded springs share the buggy's mass.
;; Unloaded springs supply zero force as the chassis travels above the road.
(func (export "stepGroundSupport")
  (param $height f32) (param $velocity f32) (param $previousGround f32)
  (param $ground f32) (param $stiffness f32) (param $damping f32)
  (param $dt f32) (param $output i32)
  (local $groundRate f32) (local $compression f32) (local $accel f32)
  (local $floor f32)
  (local.set $groundRate
    (f32.max (f32.const -12) (f32.min (f32.const 12)
      (f32.div (f32.sub (local.get $ground) (local.get $previousGround)) (local.get $dt)))))
  (local.set $compression (f32.add
    (f32.sub (local.get $ground) (local.get $height))
    (f32.div (f32.const 9.81) (local.get $stiffness))))
  (if (f32.gt (local.get $compression) (f32.const 0))
    (then (local.set $accel
      (f32.max (f32.const 0) (f32.min (f32.const 49.05) (f32.add
        (f32.mul (local.get $compression) (local.get $stiffness))
        (f32.mul (f32.sub (local.get $groundRate) (local.get $velocity)) (local.get $damping))))))))
  (local.set $velocity (f32.add (local.get $velocity)
    (f32.mul (f32.sub (local.get $accel) (f32.const 9.81)) (local.get $dt))))
  (local.set $height (f32.add (local.get $height) (f32.mul (local.get $velocity) (local.get $dt))))
  (local.set $floor (f32.sub (local.get $ground) (f32.const 0.12)))
  (if (f32.lt (local.get $height) (local.get $floor))
    (then (local.set $height (local.get $floor))
          (local.set $velocity (f32.max (local.get $groundRate) (local.get $velocity)))))
  (f32.store (local.get $output) (local.get $height))
  (f32.store offset=4 (local.get $output) (local.get $velocity))
  (f32.store offset=8 (local.get $output) (local.get $accel)))

;; The planar adapter distributes suspension load evenly across the four tires.
(func (export "tireAcceleration")
  (param $demand f32) (param $normalAccel f32) (param $surface f32) (param $tire f32)
  (result f32)
  (local $limit f32)
  (local.set $limit (f32.mul (local.get $normalAccel)
    (f32.mul (local.get $surface) (local.get $tire))))
  (f32.max (f32.neg (local.get $limit)) (f32.min (local.get $limit) (local.get $demand))))
